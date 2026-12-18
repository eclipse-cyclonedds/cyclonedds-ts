#ifndef IDLTS_GENERATOR_H
#define IDLTS_GENERATOR_H
#include <stddef.h>
#include <idl/processor.h>
#include <idlc/generator.h>

typedef struct ts_buffer { char *data; size_t size, capacity; idl_retcode_t status; } ts_buffer_t;
void ts_append(ts_buffer_t *buffer, const char *format, ...);
void ts_quote(ts_buffer_t *buffer, const char *value);
idl_retcode_t ts_generate_types(const idl_pstate_t *pstate, const idlc_generator_config_t *config, const char *runtime, ts_buffer_t *ts, ts_buffer_t *js);
#endif
