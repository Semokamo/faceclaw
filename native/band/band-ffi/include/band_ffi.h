// C interface to band-core (see band-ffi/src/lib.rs). Every returned string is JSON
// and must be freed with band_string_free.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct Link Link;

Link *band_link_new(const uint8_t *key, size_t key_len, uint32_t scheme_guess, double now, char **error);
/* Claim a band in pairing mode: answer each {"t":"claim-http"} event with band_link_claim_reply. */
Link *band_link_new_claim(double now);
char *band_link_claim_reply(Link *link, const char *reply, double now);
void band_link_free(Link *link);
char *band_link_request(Link *link);
char *band_link_feed(Link *link, const uint8_t *bytes, size_t len, double now);
char *band_link_tick(Link *link, double now);
char *band_link_set_writing(Link *link, bool on);
char *band_link_set_pointer(Link *link, bool on);
char *band_link_set_twist(Link *link, bool on);
char *band_link_set_hold_waits(Link *link, bool on);
char *band_link_set_standby(Link *link, bool on, double now);
char *band_link_stop(Link *link, double now);
void band_string_free(char *text);
