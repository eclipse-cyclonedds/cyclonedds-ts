#ifndef DDSTS_SERTYPE_H
#define DDSTS_SERTYPE_H
#include <dds/dds.h>
#include <dds/ddsi/ddsi_serdata.h>
#ifdef __cplusplus
extern "C" {
#endif
/* Cyclone DDS cannot carry samples of 2 GiB or more. Rounded down so
   transport padding still fits. Matches MAX_SIZE in fixed-layout.ts. */
#define DDSTS_MAX_CDR 0x7ffffffcu
/* Custom serialization adapter for the matching Cyclone DDS core version. */
struct ddsts_metadata {
  struct dds_type_meta_ser info, map;
};
bool ddsts_metadata_valid(const char *name, const struct ddsts_metadata *meta);
struct ddsi_sertype *ddsts_type_new(const char *name, const char *fingerprint, uint32_t representations, uint32_t extensibility, const struct ddsts_metadata *meta);
struct ddsi_serdata *ddsts_reserve(const struct ddsi_sertype *type, size_t capacity);
unsigned char *ddsts_exclusive_bytes(struct ddsi_serdata *sample);
bool ddsts_received_via_psmx(const struct ddsi_serdata *sample);
bool ddsts_commit_size(struct ddsi_serdata *sample, size_t size);
struct ddsi_serdata *ddsts_data_new(const struct ddsi_sertype *type, const void *bytes, size_t size);
#ifdef __cplusplus
}
#endif
#endif
