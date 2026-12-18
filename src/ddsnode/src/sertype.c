#include "sertype.h"
#include <dds/dds.h>
#include <dds/ddsi/ddsi_radmin.h>
#include <stdlib.h>
#include <string.h>
#include <assert.h>

#define MAX_CDR (16u * 1024u * 1024u)
struct ts_type { struct ddsi_sertype base; char fingerprint[65]; uint32_t extensibility; };
struct ts_data { struct ddsi_serdata base; uint32_t size; unsigned char bytes[]; };
/* Samples, if requested by Cyclone itself, are opaque CDR blobs. */
struct ts_sample { size_t size; unsigned char *bytes; };
static const struct ddsi_serdata_ops data_ops;
static struct ts_data *allocate(const struct ddsi_sertype *type, enum ddsi_serdata_kind kind, size_t size) {
  if (size > MAX_CDR) return NULL;
  struct ts_data *d = calloc(1, sizeof(*d) + ((size + 3u) & ~(size_t)3u));
  if (!d) return NULL;
  ddsi_serdata_init(&d->base, type, kind);
  d->base.hash = type->serdata_basehash;
  d->size = (uint32_t)size;
  return d;
}
static bool valid(const struct ts_data *d) {
  if (d->base.kind != SDK_DATA) return true;
  if (d->size < 4 || d->bytes[0] != 0 || d->bytes[2] != 0 || d->bytes[3] > 3) return false;
  const struct ts_type *t = (const struct ts_type *)d->base.type;
  const uint8_t format = d->bytes[1] & 0xfeu;
  if (format == 0) return t->extensibility == 0 && (t->base.allowed_data_representation & DDS_DATA_REPRESENTATION_FLAG_XCDR1);
  const uint8_t expected = t->extensibility == 2 ? 10 : t->extensibility == 1 ? 8 : 6;
  return format == expected && (t->base.allowed_data_representation & DDS_DATA_REPRESENTATION_FLAG_XCDR2);
}
static void data_free(struct ddsi_serdata *d) { free(d); }
static uint32_t data_size(const struct ddsi_serdata *d) { return ((const struct ts_data *)d)->size; }
static bool eqkey(const struct ddsi_serdata *a, const struct ddsi_serdata *b) { (void)a; (void)b; return true; }
static struct ddsi_serdata *from_iov(const struct ddsi_sertype *t, enum ddsi_serdata_kind kind,
                                    ddsrt_msg_iovlen_t n, const ddsrt_iovec_t *iov, size_t size) {
  struct ts_data *d = allocate(t, kind, size); if (!d) return NULL;
  size_t offset = 0;
  for (ddsrt_msg_iovlen_t i = 0; i < n && offset < size; i++) {
    size_t count = iov[i].iov_len < size - offset ? iov[i].iov_len : size - offset;
    memcpy(d->bytes + offset, iov[i].iov_base, count); offset += count;
  }
  if (offset != size || !valid(d)) { free(d); return NULL; }
  return &d->base;
}
static struct ddsi_serdata *from_ser(const struct ddsi_sertype *t, enum ddsi_serdata_kind kind,
                                    const struct ddsi_rdata *frag, size_t size) {
  struct ts_data *d = allocate(t, kind, size); if (!d) return NULL;
  size_t offset = 0;
  while (frag && offset < size) {
    if (frag->min > offset || frag->maxp1 > size || frag->maxp1 < frag->min) { free(d); return NULL; }
    if (frag->maxp1 > offset) {
      const unsigned char *payload = DDSI_RMSG_PAYLOADOFF(frag->rmsg, DDSI_RDATA_PAYLOAD_OFF(frag));
      memcpy(d->bytes + offset, payload + offset - frag->min, frag->maxp1 - offset);
      offset = frag->maxp1;
    }
    frag = frag->nextfrag;
  }
  if (offset != size || !valid(d)) { free(d); return NULL; }
  return &d->base;
}
static void to_ser(const struct ddsi_serdata *b, size_t offset, size_t size, void *dest) {
  const struct ts_data *d = (const struct ts_data *)b;
  assert(offset + size <= ((d->size + 3u) & ~3u));
  memcpy(dest, d->bytes + offset, size);
}
static struct ddsi_serdata *to_ref(const struct ddsi_serdata *b, size_t offset, size_t size, ddsrt_iovec_t *iov) {
  const struct ts_data *d = (const struct ts_data *)b;
  assert(offset + size <= ((d->size + 3u) & ~3u));
  iov->iov_base = (void *)(d->bytes + offset); iov->iov_len = size;
  return ddsi_serdata_ref(b);
}
static void unref(struct ddsi_serdata *b, const ddsrt_iovec_t *iov) { (void)iov; ddsi_serdata_unref(b); }
static struct ddsi_serdata *from_keyhash(const struct ddsi_sertype *t, const struct ddsi_keyhash *key) {
  (void)key; struct ts_data *d = allocate(t, SDK_KEY, 4); if (!d) return NULL; d->bytes[1] = 1; return &d->base;
}
static struct ddsi_serdata *to_untyped(const struct ddsi_serdata *b) {
  struct ts_data *d = allocate(b->type, SDK_KEY, 4); if (!d) return NULL;
  d->bytes[1] = 1; d->base.type = NULL; return &d->base;
}
static bool to_sample(const struct ddsi_serdata *b, void *sample, void **buf, void *lim) {
  (void)lim; if (buf) return false;
  const struct ts_data *d = (const struct ts_data *)b; struct ts_sample *s = sample;
  s->bytes = malloc(d->size); if (!s->bytes && d->size) return false;
  s->size = d->size; memcpy(s->bytes, d->bytes, d->size); return true;
}
static bool untyped_to_sample(const struct ddsi_sertype *t, const struct ddsi_serdata *b, void *sample, void **buf, void *lim) {
  (void)t; return to_sample(b, sample, buf, lim);
}
static struct ddsi_serdata *from_sample(const struct ddsi_sertype *t, enum ddsi_serdata_kind kind, const void *sample) {
  const struct ts_sample *s = sample;
  ddsrt_iovec_t iov = { .iov_base = s->bytes, .iov_len = s->size };
  return from_iov(t, kind, 1, &iov, s->size);
}
static size_t print_data(const struct ddsi_sertype *t, const struct ddsi_serdata *b, char *dest, size_t size) {
  (void)t; (void)b; if (size) dest[0] = 0; return 0;
}
static void keyhash(const struct ddsi_serdata *b, struct ddsi_keyhash *key, bool md5) {
  (void)b; (void)md5; memset(key, 0, sizeof(*key));
}
static const struct ddsi_serdata_ops data_ops = {
  .eqkey = eqkey, .get_size = data_size, .from_ser = from_ser, .from_ser_iov = from_iov,
  .from_keyhash = from_keyhash, .from_sample = from_sample, .to_ser = to_ser,
  .to_ser_ref = to_ref, .to_ser_unref = unref, .to_sample = to_sample,
  .to_untyped = to_untyped, .untyped_to_sample = untyped_to_sample, .free = data_free,
  .print = print_data, .get_keyhash = keyhash
};
static void type_free(struct ddsi_sertype *t) { ddsi_sertype_fini(t); free(t); }
static void zero_samples(const struct ddsi_sertype *t, void *samples, size_t count) {
  (void)t; memset(samples, 0, count * sizeof(struct ts_sample));
}
static void realloc_samples(void **ptrs, const struct ddsi_sertype *t, void *old, size_t oldcount, size_t count) {
  (void)t; struct ts_sample *samples = dds_realloc(old, count * sizeof(*samples));
  if (count > oldcount) memset(samples + oldcount, 0, (count - oldcount) * sizeof(*samples));
  for (size_t i = 0; i < count; i++) ptrs[i] = samples + i;
}
static void free_samples(const struct ddsi_sertype *t, void **ptrs, size_t count, dds_free_op_t op) {
  (void)t;
  for (size_t i = 0; i < count; i++) { struct ts_sample *s = ptrs[i]; free(s->bytes); s->bytes = NULL; s->size = 0; }
  if ((op & DDS_FREE_ALL_BIT) && count) dds_free(ptrs[0]);
}
static bool equal_type(const struct ddsi_sertype *a, const struct ddsi_sertype *b) {
  return a->allowed_data_representation == b->allowed_data_representation &&
    ((const struct ts_type *)a)->extensibility == ((const struct ts_type *)b)->extensibility &&
    strcmp(((const struct ts_type *)a)->fingerprint, ((const struct ts_type *)b)->fingerprint) == 0;
}
static uint32_t hash_type(const struct ddsi_sertype *t) {
  const unsigned char *p = (const unsigned char *)((const struct ts_type *)t)->fingerprint;
  uint32_t h = 2166136261u; while (*p) h = (h ^ *p++) * 16777619u; return h;
}
static const struct ddsi_sertype_ops type_ops = {
  .version = ddsi_sertype_v0, .free = type_free, .zero_samples = zero_samples,
  .realloc_samples = realloc_samples, .free_samples = free_samples, .equal = equal_type, .hash = hash_type
};
struct ddsi_sertype *ddsts_type_new(const char *name, const char *fingerprint, uint32_t representations, uint32_t extensibility) {
  if (strlen(fingerprint) != 64 || representations == 0 || (representations & ~(DDS_DATA_REPRESENTATION_FLAG_XCDR1 | DDS_DATA_REPRESENTATION_FLAG_XCDR2)) || extensibility > 2 ||
      (extensibility != 0 && (representations & DDS_DATA_REPRESENTATION_FLAG_XCDR1))) return NULL;
  struct ts_type *t = calloc(1, sizeof(*t)); if (!t) return NULL;
  memcpy(t->fingerprint, fingerprint, 65);
  t->extensibility = extensibility;
  ddsi_sertype_init_props(&t->base, name, &type_ops, &data_ops, sizeof(struct ts_sample),
                          extensibility == 2 ? DDS_DATA_TYPE_CONTAINS_MUTABLE : extensibility == 1 ? DDS_DATA_TYPE_CONTAINS_APPENDABLE : 0,
                          representations, 0);
  return &t->base;
}
struct ddsi_serdata *ddsts_data_new(const struct ddsi_sertype *type, const void *bytes, size_t size) {
  ddsrt_iovec_t iov = { .iov_base = (void *)bytes, .iov_len = size };
  return ddsi_serdata_from_ser_iov(type, SDK_DATA, 1, &iov, size);
}
