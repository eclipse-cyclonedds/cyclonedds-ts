#include "generator.h"
#include "idlts_export.h"
#include <idl/file.h>
#include <idl/heap.h>
#include <stdio.h>
#include <stdlib.h>

static const char *runtime = "@eclipse-cyclonedds/cyclonedds";
static const idlc_option_t runtime_option = {
  IDLC_STRING, { .string = &runtime }, 'f', "ts-runtime", "<module>", "Runtime import specifier (default: @eclipse-cyclonedds/cyclonedds)."
};
static const idlc_option_t *options[] = { &runtime_option, NULL };
IDLTS_EXPORT const idlc_option_t **generator_options(void) { return options; }

IDLTS_EXPORT idl_retcode_t generate(const idl_pstate_t *pstate, const idlc_generator_config_t *config) {
  ts_buffer_t ts = {0}, js = {0};
  char *ts_path = NULL, *js_path = NULL;
  FILE *ts_file = NULL, *js_file = NULL;
  idl_retcode_t result = ts_generate_types(pstate, config, runtime, &ts, &js);
  if (result) goto done;
  const char *source = pstate->sources->path->name;
  if ((result = idl_generate_out_file(source, config->output_dir, config->base_dir, "ts", &ts_path, false)) < 0 ||
      (result = idl_generate_out_file(source, config->output_dir, config->base_dir, "mjs", &js_path, false)) < 0) goto done;
  ts_file = fopen(ts_path, "wb"); js_file = fopen(js_path, "wb");
  if (!ts_file || !js_file) { result = IDL_RETCODE_NO_ACCESS; goto done; }
  if (fwrite(ts.data, 1, ts.size, ts_file) != ts.size || fwrite(js.data, 1, js.size, js_file) != js.size)
    result = IDL_RETCODE_NO_SPACE;
done:
  if (ts_file && fclose(ts_file) != 0) result = IDL_RETCODE_NO_SPACE;
  if (js_file && fclose(js_file) != 0) result = IDL_RETCODE_NO_SPACE;
  if (result && ts_path) remove(ts_path);
  if (result && js_path) remove(js_path);
  if (result) idl_error(pstate, NULL, "idlts generation failed (%d)", result);
  idl_free(ts_path); idl_free(js_path); free(ts.data); free(js.data);
  return result;
}
