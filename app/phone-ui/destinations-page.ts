import { Frame } from "@nativescript/core";
import {
  addCustomDestination,
  HOME_DESTINATION_ID,
  loadCustomDestinations,
  removeCustomDestination,
  setDestinationAddress,
  updateCustomDestination,
  WORK_DESTINATION_ID,
} from "../apps/navigate/destinations";
import { navigateHomeAddressSetting, navigateWorkAddressSetting, onAnySettingChanged } from "../ui/dashboard-settings";
import { openSettingsPage, openTextPage, type SettingsRow } from "./settings-list";

const ADDRESS_HINT = "Street, city, or a place's name";

/** Navigate's saved places, set up on the phone: Home, Work, and named ones. */
export function openDestinationsPage(): void {
  openSettingsPage({
    title: "Destinations",
    watch: onAnySettingChanged,
    sections: () => [
      {
        rows: [
          addressRow("Home", HOME_DESTINATION_ID, navigateHomeAddressSetting.get()),
          addressRow("Work", WORK_DESTINATION_ID, navigateWorkAddressSetting.get()),
        ],
      },
      {
        header: "Places",
        footer: "Navigate on the glasses lists these to go to. The address is looked up when you start.",
        rows: [
          ...loadCustomDestinations().map((place): SettingsRow => ({
            kind: "nav", label: place.name, value: place.address, open: () => openPlacePage(place.id, place.name, place.address),
          })),
          { kind: "button", label: "Add a destination", run: addPlace },
        ],
      },
    ],
  });
}

function addressRow(label: string, id: string, address: string): SettingsRow {
  return {
    kind: "nav", label, value: address || "Not set",
    open: () => openTextPage({ title: label, value: address, hint: ADDRESS_HINT, save: (text) => { setDestinationAddress(id, text.trim()); } }),
  };
}

/** Name first, then the address; the place is saved once both are given. */
function addPlace(): void {
  openTextPage({
    title: "New destination",
    value: "",
    hint: "Name",
    save: (name) => {
      const trimmed = name.trim();
      if (!trimmed) return "Give it a name.";
      // After this page has gone back.
      setTimeout(() => openTextPage({
        title: trimmed,
        value: "",
        hint: ADDRESS_HINT,
        save: (address) => {
          if (!address.trim()) return "Give it an address.";
          addCustomDestination(trimmed, address.trim());
          return undefined;
        },
      }), 0);
      return undefined;
    },
  });
}

function openPlacePage(id: string, name: string, address: string): void {
  openSettingsPage({
    title: name,
    watch: onAnySettingChanged,
    sections: () => {
      // As saved now (renamed or moved since this page opened).
      const place = loadCustomDestinations().find((saved) => saved.id === id);
      return placeRows(id, place?.name ?? name, place?.address ?? address);
    },
  });
}

function placeRows(id: string, name: string, address: string): Array<{ rows: SettingsRow[] }> {
  return [{
      rows: [
        { kind: "nav", label: "Name", value: name, open: () => openTextPage({ title: "Name", value: name, save: (text) => { if (text.trim()) updateCustomDestination(id, { name: text.trim() }); } }) },
        { kind: "nav", label: "Address", value: address, open: () => openTextPage({ title: "Address", value: address, hint: ADDRESS_HINT, save: (text) => { if (text.trim()) updateCustomDestination(id, { address: text.trim() }); } }) },
        { kind: "button", label: "Remove", run: () => { removeCustomDestination(id); Frame.topmost()?.goBack(); } },
      ],
  }];
}
