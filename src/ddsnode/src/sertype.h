#ifndef DDSTS_SERTYPE_H
#define DDSTS_SERTYPE_H
#include <dds/ddsi/ddsi_serdata.h>
#ifdef __cplusplus
extern "C" {
#endif
/* Custom serialization adapter for the matching Cyclone DDS core version. */
struct ddsi_sertype *ddsts_type_new(const char *name, const char *fingerprint, uint32_t representations, uint32_t extensibility);
struct ddsi_serdata *ddsts_data_new(const struct ddsi_sertype *type, const void *bytes, size_t size);
#ifdef __cplusplus
}
#endif
#endif
