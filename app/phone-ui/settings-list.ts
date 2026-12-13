import {
  ActionBar,
  ActionItem,
  Frame,
  GridLayout,
  Label,
  NavigationButton,
  Page,
  ScrollView,
  Slider,
  StackLayout,
  Switch,
  TextField,
  isAndroid,
  type View,
} from "@nativescript/core";

/**
 * Settings pages in the phone's standard style (like iOS Settings): grouped lists with a
 * header and a footer note per section; a row opens a page, flips a switch, picks one of
 * several (a checkmark list) or edits a value (a text field page with Save). Built in code
 * from a description that is read again whenever the page shows or a setting changes, so
 * every page shows current values without its own bindings. Styles: settings-page.css.
 */

export type SettingsRow =
  /** Opens something (another page): label, the current value in grey, a chevron. */
  | { kind: "nav"; label: string; value?: string; open: () => void }
  | { kind: "switch"; label: string; on: boolean; set: (on: boolean) => void; enabled?: boolean }
  /** An action, in the tint colour (red when destructive). */
  | { kind: "button"; label: string; destructive?: boolean; run: () => void | Promise<void> }
  /** One of a list, with a checkmark when chosen; a tap chooses (or toggles) it. */
  | { kind: "check"; label: string; checked: boolean; detail?: string; choose: () => void }
  | { kind: "info"; label: string; value: string }
  | { kind: "slider"; min: number; max: number; value: number; enabled: boolean; set: (value: number) => void };

export type SettingsSection = { header?: string; footer?: string; rows: SettingsRow[] };

export type SettingsPageSpec = {
  title: string;
  sections: () => SettingsSection[];
  /** Subscribe to what the page shows; the returned function unsubscribes. */
  watch?: (refresh: () => void) => () => void;
  /** Runs once when the page first shows (start a load, then refresh). */
  start?: (refresh: () => void) => void;
};

/** How long after a control on the page changed a setting its own echo doesn't rebuild the page. */
const OWN_CHANGE_QUIET_MS = 600;
const CHEVRON = "›";
const CHECKMARK = "✓";

/** Push a new settings page. */
export function openSettingsPage(spec: SettingsPageSpec): void {
  Frame.topmost()?.navigate({ create: () => createSettingsPage(spec), animated: true });
}

/** A new page showing `spec`. */
export function createSettingsPage(spec: SettingsPageSpec): Page {
  const page = new Page();
  page.className = "settings-page";
  page.actionBar = new ActionBar();
  page.actionBar.title = spec.title;
  if (isAndroid) {
    const back = new NavigationButton();
    back.android.systemIcon = "ic_menu_back";
    back.on("tap", () => Frame.topmost()?.goBack());
    page.actionBar.navigationButton = back;
  }
  fillSettingsPage(page, spec);
  return page;
}

/** Show `spec` in an existing page (the root Settings page, from XML). */
export function fillSettingsPage(page: Page, spec: SettingsPageSpec): void {
  const scroll = new ScrollView();
  page.content = scroll;
  let quietUntil = 0;
  let started = false;
  let unwatch: (() => void) | null = null;
  const render = () => {
    const offset = scroll.verticalOffset;
    scroll.content = buildList(spec.sections(), () => { quietUntil = Date.now() + OWN_CHANGE_QUIET_MS; }, render);
    if (offset > 0) setTimeout(() => scroll.scrollToVerticalOffset(offset, false), 0);
  };
  // Several changes at once (one setting fans out to many properties) rebuild once.
  let pending: ReturnType<typeof setTimeout> | null = null;
  const refresh = () => {
    if (Date.now() < quietUntil || pending !== null) return;
    pending = setTimeout(() => {
      pending = null;
      render();
    }, 0);
  };
  // navigatedTo also runs on coming back from a page this one opened: show what changed there.
  page.on("navigatedTo", () => {
    render();
    if (!started) {
      started = true;
      spec.start?.(refresh);
    }
  });
  page.on("loaded", () => {
    if (!unwatch && spec.watch) unwatch = spec.watch(refresh);
  });
  page.on("unloaded", () => {
    unwatch?.();
    unwatch = null;
  });
  render();
}

function buildList(sections: SettingsSection[], ownChange: () => void, rerender: () => void): View {
  const list = new StackLayout();
  list.className = "settings-list";
  for (const section of sections) {
    if (!section.rows.length && !section.footer) continue;
    if (section.header) list.addChild(textLabel(section.header.toUpperCase(), "settings-section-header"));
    if (section.rows.length) {
      const group = new StackLayout();
      group.className = "settings-group";
      section.rows.forEach((row, index) => {
        if (index > 0) {
          const line = new StackLayout();
          line.className = "settings-separator";
          group.addChild(line);
        }
        group.addChild(buildRow(row, ownChange, rerender));
      });
      list.addChild(group);
    }
    if (section.footer) list.addChild(textLabel(section.footer, "settings-section-footer"));
  }
  return list;
}

function textLabel(text: string, className: string): Label {
  const label = new Label();
  label.text = text;
  label.textWrap = true;
  label.className = className;
  return label;
}

function buildRow(row: SettingsRow, ownChange: () => void, rerender: () => void): View {
  if (row.kind === "slider") {
    const slider = new Slider();
    slider.minValue = row.min;
    slider.maxValue = row.max;
    slider.value = row.value;
    slider.isEnabled = row.enabled;
    slider.className = "settings-slider";
    slider.on("valueChange", () => {
      ownChange();
      row.set(slider.value);
    });
    const wrap = new StackLayout();
    wrap.className = "settings-row";
    wrap.addChild(slider);
    return wrap;
  }
  const grid = new GridLayout();
  grid.className = "settings-row";
  grid.columns = "*, auto, auto";
  grid.rows = "auto";
  const title = textLabel(row.label, row.kind === "button" ? (row.destructive ? "settings-row-label settings-row-destructive" : "settings-row-label settings-row-action") : "settings-row-label");
  title.verticalAlignment = "middle";
  grid.addChild(title);
  const add = (view: View, column: number) => {
    view.verticalAlignment = "middle";
    GridLayout.setColumn(view, column);
    grid.addChild(view);
  };
  switch (row.kind) {
    case "nav": {
      if (row.value) {
        const value = new Label();
        value.text = row.value;
        value.className = "settings-row-value";
        value.textWrap = false;
        add(value, 1);
      }
      add(textLabel(CHEVRON, "settings-row-chevron"), 2);
      grid.on("tap", () => row.open());
      break;
    }
    case "switch": {
      const toggle = new Switch();
      toggle.checked = row.on;
      toggle.isEnabled = row.enabled ?? true;
      toggle.className = "settings-switch";
      toggle.on("checkedChange", () => {
        if (toggle.checked === row.on) return;
        ownChange();
        row.set(toggle.checked);
      });
      add(toggle, 2);
      break;
    }
    case "button":
      grid.on("tap", () => { void Promise.resolve(row.run()).finally(rerender); });
      break;
    case "check": {
      if (row.detail) {
        const detail = new Label();
        detail.text = row.detail;
        detail.className = "settings-row-value";
        add(detail, 1);
      }
      if (row.checked) add(textLabel(CHECKMARK, "settings-row-check"), 2);
      grid.on("tap", () => { row.choose(); rerender(); });
      break;
    }
    case "info": {
      const value = textLabel(row.value, "settings-row-value settings-row-info");
      add(value, 1);
      grid.columns = "auto, *, auto";
      break;
    }
  }
  return grid;
}

// ---- standard pages ----

export type ChoiceOption<T> = { value: T; label: string; detail?: string };

/**
 * Pick one of a list: a checkmark on the current one; a tap chooses it and goes back. The
 * options may load (a server's models): "Loading…" shows until they arrive, and an error
 * goes in the footer. `more` adds rows under the list (e.g. "Type a model id…").
 */
export function openChoicePage<T>(options: {
  title: string;
  footer?: string;
  current: () => T;
  load: () => ChoiceOption<T>[] | Promise<{ options: ChoiceOption<T>[]; error?: string }>;
  choose: (value: T) => void;
  more?: SettingsRow[];
}): void {
  let loaded: ChoiceOption<T>[] | null = null;
  let error = "";
  const first = options.load();
  if (Array.isArray(first)) loaded = first;
  openSettingsPage({
    title: options.title,
    start: (refresh) => {
      if (Array.isArray(first)) return;
      void first
        .then((result) => { loaded = result.options; error = result.error ?? ""; })
        .catch((reason) => { loaded = []; error = String((reason as Error)?.message ?? reason); })
        .finally(refresh);
    },
    sections: () => {
      const current = options.current();
      const rows: SettingsRow[] = loaded === null
        ? [{ kind: "info", label: "Loading…", value: "" }]
        : loaded.map((option) => ({
          kind: "check" as const,
          label: option.label,
          detail: option.detail,
          checked: option.value === current,
          choose: () => {
            options.choose(option.value);
            Frame.topmost()?.goBack();
          },
        }));
      return [
        { rows, footer: [error, options.footer].filter(Boolean).join("\n\n") || undefined },
        ...(options.more?.length ? [{ rows: options.more }] : []),
      ];
    },
  });
}

/**
 * Edit one value: a text field and a note under it; Save stores it (or shows why not, when
 * `save` returns an error) and goes back.
 */
export function openTextPage(options: {
  title: string;
  value: string;
  hint?: string;
  footer?: string;
  secure?: boolean;
  keyboard?: "url" | "number" | "email";
  save: (text: string) => string | null | void;
}): void {
  Frame.topmost()?.navigate({
    animated: true,
    create: () => {
      const page = new Page();
      page.className = "settings-page";
      page.actionBar = new ActionBar();
      page.actionBar.title = options.title;
      const field = new TextField();
      field.text = options.value;
      field.hint = options.hint ?? "";
      field.secure = options.secure ?? false;
      field.autocorrect = false;
      field.autocapitalizationType = "none";
      if (options.keyboard) field.keyboardType = options.keyboard;
      field.className = "settings-text-field";
      field.returnKeyType = "done";
      const footer = textLabel(options.footer ?? "", "settings-section-footer");
      const error = textLabel("", "settings-section-footer settings-row-destructive");
      error.visibility = "collapse";
      const save = () => {
        const problem = options.save(String(field.text ?? ""));
        if (problem) {
          error.text = problem;
          error.visibility = "visible";
          return;
        }
        field.dismissSoftInput();
        Frame.topmost()?.goBack();
      };
      field.on("returnPress", save);
      const item = new ActionItem();
      item.text = "Save";
      // Each platform has only its own settings object (the other is undefined).
      if (isAndroid) item.android.position = "actionBar";
      else item.ios.position = "right";
      item.on("tap", save);
      page.actionBar.actionItems.addItem(item);
      const group = new StackLayout();
      group.className = "settings-group";
      const row = new StackLayout();
      row.className = "settings-row";
      row.addChild(field);
      group.addChild(row);
      const list = new StackLayout();
      list.className = "settings-list";
      list.addChild(group);
      list.addChild(error);
      if (options.footer) list.addChild(footer);
      const scroll = new ScrollView();
      scroll.content = list;
      page.content = scroll;
      page.on("navigatedTo", () => field.focus());
      return page;
    },
  });
}
