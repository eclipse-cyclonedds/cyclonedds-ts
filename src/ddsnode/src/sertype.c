#include "sertype.h"
#include <dds/dds.h>
#include <dds/ddsc/dds_psmx.h>
#include <dds/ddsi/ddsi_radmin.h>
#ifdef DDS_HAS_TYPELIB
#include <dds/ddsi/ddsi_typelib.h>
#include <dds/ddsrt/heap.h>
#endif
#include <stdlib.h>
#include <string.h>
#include <assert.h>

#define MAX_METADATA (16u * 1024u * 1024u)
struct ts_type { struct ddsi_sertype base; char fingerprint[65]; uint32_t extensibility;
  struct ddsts_metadata meta;
  unsigned char storage[];
};
struct ts_data { struct ddsi_serdata base; uint32_t size; uint32_t psmx; unsigned char bytes[]; };
/* Samples, if requested by Cyclone itself, are opaque CDR blobs. */
struct ts_sample { size_t size; unsigned char *bytes; };
static const struct ddsi_serdata_ops data_ops;
static struct ts_data *allocate(const struct ddsi_sertype *type, enum ddsi_serdata_kind kind, size_t size) {
  if (size > DDSTS_MAX_CDR) return NULL;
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
  if (format == (t->extensibility == 2 ? 2 : 0)) return (t->base.allowed_data_representation & DDS_DATA_REPRESENTATION_FLAG_XCDR1);
  const uint8_t expected = t->extensibility == 2 ? 10 : t->extensibility == 1 ? 8 : 6;
  return format == expected && (t->base.allowed_data_representation & DDS_DATA_REPRESENTATION_FLAG_XCDR2);
}
static bool finish_serialized_data(struct ts_data *d) {
  if (!valid(d)) return false;
  if (d->base.kind != SDK_DATA) return true;
  const uint32_t pad = (4u - d->size % 4u) % 4u;
  if (d->bytes[3]) return pad == 0 && d->size >= 4u + d->bytes[3];
  // RTPS transmits whole 4-byte words. Tell the reader where the CDR ends.
  d->bytes[3] = (unsigned char)pad;
  memset(d->bytes + d->size, 0, pad);
  d->size += pad;
  return true;
}
static void data_free(struct ddsi_serdata *d) {
  if (d->loan) dds_loaned_sample_unref(d->loan);
  free(d);
}
struct ddsi_serdata *ddsts_reserve(const struct ddsi_sertype *type, size_t capacity) {
  if (type->serdata_ops != &data_ops || capacity < 4) return NULL;
  struct ts_data *d = allocate(type, SDK_DATA, capacity);
  return d ? &d->base : NULL;
}
unsigned char *ddsts_exclusive_bytes(struct ddsi_serdata *sample) {
  // A read, a second reader or a reliable writer history can share the
  // same sample. Never expose a mutable JS view into shared DDS storage.
  if (sample->ops != &data_ops || sample->loan || ddsrt_atomic_ld32(&sample->refc) != 1) return NULL;
  return ((struct ts_data *)sample)->bytes;
}
bool ddsts_received_via_psmx(const struct ddsi_serdata *sample) {
  return sample->ops == &data_ops && ((const struct ts_data *)sample)->psmx;
}
bool ddsts_commit_size(struct ddsi_serdata *sample, size_t size) {
  struct ts_data *d = (struct ts_data *)sample;
  if (size > d->size || size < 4) return false;
  d->size = (uint32_t)size;
  return finish_serialized_data(d);
}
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
  if (offset != size || !finish_serialized_data(d)) { free(d); return NULL; }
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
// PSMX sends the encapsulation separately. The application representation
// contains pointers, so only serialized payloads can cross process boundaries.
static struct ddsi_serdata *from_psmx(const struct ddsi_sertype *t, dds_loaned_sample_t *loan) {
  const dds_psmx_metadata_t *md = loan->metadata;
  if (md->sample_size > DDSTS_MAX_CDR - 4 || (md->sample_state != DDS_LOANED_SAMPLE_STATE_SERIALIZED_DATA &&
      md->sample_state != DDS_LOANED_SAMPLE_STATE_SERIALIZED_KEY)) return NULL;
  const enum ddsi_serdata_kind kind = md->sample_state == DDS_LOANED_SAMPLE_STATE_SERIALIZED_DATA ? SDK_DATA : SDK_KEY;
  struct ts_data *d = allocate(t, kind, 4u + md->sample_size);
  if (!d) return NULL;
  memcpy(d->bytes, &md->cdr_identifier, 2);
  memcpy(d->bytes + 2, &md->cdr_options, 2);
  if (md->sample_size) memcpy(d->bytes + 4, loan->sample_ptr, md->sample_size);
  if (!valid(d)) { free(d); return NULL; }
  d->psmx = true;
  d->base.timestamp.v = md->timestamp;
  d->base.statusinfo = md->statusinfo;
  return &d->base;
}
static struct ddsi_serdata *from_loan(const struct ddsi_sertype *t, enum ddsi_serdata_kind kind,
                                    const char *sample, dds_loaned_sample_t *loan, bool require_cdr) {
  (void)require_cdr;
  struct ddsi_serdata *d = from_sample(t, kind, sample);
  if (d) d->loan = loan;
  return d;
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
  .print = print_data, .get_keyhash = keyhash, .from_psmx = from_psmx, .from_loaned_sample = from_loan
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
bool ddsts_metadata_valid(const char *name, const struct ddsts_metadata *meta) {
  if (!meta->info.sz && !meta->map.sz) return true;
#ifdef DDS_HAS_TYPELIB
  ddsi_typeinfo_t *info = ddsi_typeinfo_deser(meta->info.data, meta->info.sz);
  if (!info) return false;
  ddsi_typemap_t *map = ddsi_typemap_deser(meta->map.data, meta->map.sz);
  const ddsi_typeid_t *id = ddsi_typeinfo_complete_typeid(info);
  const char *actual = map && id ? ddsi_typemap_get_type_name(map, id) : NULL;
  const bool valid = actual && strcmp(name, actual) == 0;
  if (map) { ddsi_typemap_fini(map); ddsrt_free(map); }
  ddsi_typeinfo_free(info);
  return valid;
#else
  (void)name;
  return false;
#endif
}

#ifdef DDS_HAS_TYPELIB
// Each callback transfers a fresh object to Cyclone's type library.
static ddsi_typeinfo_t *type_info(const struct ddsi_sertype *t) {
  const struct dds_type_meta_ser *info = &((const struct ts_type *)t)->meta.info;
  return ddsi_typeinfo_deser(info->data, info->sz);
}
static ddsi_typemap_t *type_map(const struct ddsi_sertype *t) {
  const struct dds_type_meta_ser *map = &((const struct ts_type *)t)->meta.map;
  return ddsi_typemap_deser(map->data, map->sz);
}
static ddsi_typeid_t *type_id(const struct ddsi_sertype *t, ddsi_typeid_kind_t kind) {
  ddsi_typeinfo_t *info = type_info(t);
  if (!info) return NULL;
  ddsi_typeid_t *id = ddsi_typeinfo_typeid(info, kind);
  ddsi_typeinfo_free(info);
  return id;
}
#endif
static bool equal_type(const struct ddsi_sertype *a, const struct ddsi_sertype *b) {
  const struct ddsts_metadata *x = &((const struct ts_type *)a)->meta, *y = &((const struct ts_type *)b)->meta;
  return x->info.sz == y->info.sz && (!x->info.sz || !memcmp(x->info.data, y->info.data, x->info.sz)) &&
    a->allowed_data_representation == b->allowed_data_representation &&
    ((const struct ts_type *)a)->extensibility == ((const struct ts_type *)b)->extensibility &&
    strcmp(((const struct ts_type *)a)->fingerprint, ((const struct ts_type *)b)->fingerprint) == 0;
}
static uint32_t hash_type(const struct ddsi_sertype *t) {
  const unsigned char *p = (const unsigned char *)((const struct ts_type *)t)->fingerprint;
  uint32_t h = 2166136261u; while (*p) h = (h ^ *p++) * 16777619u; return h;
}
static const struct ddsi_sertype_ops type_ops = {
#ifdef DDS_HAS_TYPELIB
  .type_id = type_id, .type_info = type_info, .type_map = type_map,
#endif
  .version = ddsi_sertype_v0, .free = type_free, .zero_samples = zero_samples,
  .realloc_samples = realloc_samples, .free_samples = free_samples, .equal = equal_type, .hash = hash_type
};
struct ddsi_sertype *ddsts_type_new(const char *name, const char *fingerprint, uint32_t representations, uint32_t extensibility, const struct ddsts_metadata *meta) {
  if (strlen(fingerprint) != 64 || representations == 0 || (representations & ~(DDS_DATA_REPRESENTATION_FLAG_XCDR1 | DDS_DATA_REPRESENTATION_FLAG_XCDR2)) || extensibility > 2) return NULL;
  if (meta->info.sz > MAX_METADATA || meta->map.sz > MAX_METADATA) return NULL;
  struct ts_type *t = calloc(1, sizeof(*t) + meta->info.sz + meta->map.sz);
  if (!t) return NULL;
  if (meta->info.sz) {
    memcpy(t->storage, meta->info.data, meta->info.sz);
    memcpy(t->storage + meta->info.sz, meta->map.data, meta->map.sz);
    t->meta.info = (struct dds_type_meta_ser){ t->storage, meta->info.sz };
    t->meta.map = (struct dds_type_meta_ser){ t->storage + meta->info.sz, meta->map.sz };
  }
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
