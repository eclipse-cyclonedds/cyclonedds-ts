#include "generator.h"
#include <idl/heap.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_OUTPUT (16u * 1024u * 1024u)
#define MAX_DEPTH 128u

void ts_append(ts_buffer_t *b, const char *format, ...) {
  if (b->status) return;
  va_list args, copy;
  va_start(args, format); va_copy(copy, args);
  int count = vsnprintf(NULL, 0, format, copy); va_end(copy);
  if (count < 0 || (size_t)count > MAX_OUTPUT - b->size) {
    b->status = IDL_RETCODE_OUT_OF_RANGE; va_end(args); return;
  }
  size_t needed = b->size + (size_t)count + 1;
  if (needed > b->capacity) {
    size_t capacity = b->capacity ? b->capacity * 2 : 256;
    if (capacity < needed) capacity = needed;
    char *data = realloc(b->data, capacity);
    if (!data) { b->status = IDL_RETCODE_NO_MEMORY; va_end(args); return; }
    b->data = data; b->capacity = capacity;
  }
  vsnprintf(b->data + b->size, b->capacity - b->size, format, args);
  b->size += (size_t)count; va_end(args);
}
void ts_quote(ts_buffer_t *b, const char *value) {
  ts_append(b, "\"");
  for (const unsigned char *p = (const unsigned char *)value; *p; p++) {
    if (*p == '"' || *p == '\\') ts_append(b, "\\%c", *p);
    else if (*p < 32) ts_append(b, "\\u%04x", (unsigned)*p);
    else ts_append(b, "%c", *p);
  }
  ts_append(b, "\"");
}
struct context {
  const idl_pstate_t *pstate;
  const idlc_generator_config_t *config;
  bool wide_labels;
  ts_buffer_t *ts, *js;
  const void *stack[MAX_DEPTH];
  bool optional_edge[MAX_DEPTH];
  char **names;
  size_t count;
  idl_retcode_t status;
};
static void fail(struct context *ctx, const void *node, const char *message) {
  if (!ctx->status) idl_error(ctx->pstate, node ? idl_location(node) : NULL, "idlts: %s", message);
  ctx->status = IDL_RETCODE_UNSUPPORTED;
}
static void qualified(ts_buffer_t *out, const void *node, const char *separator) {
  const void *parent = idl_parent(node);
  if (parent && idl_is_typedef(parent)) parent = idl_parent(parent);
  if (parent && idl_is_module(parent)) { qualified(out, parent, separator); ts_append(out, "%s", separator); }
  ts_append(out, "%s", idl_identifier(node));
}
static const char *primitive(const void *node) {
  switch (idl_type(node)) {
    case IDL_BOOL: return "boolean";
    case IDL_WCHAR: return "wchar";
    case IDL_CHAR: case IDL_OCTET: case IDL_UINT8: return "uint8";
    case IDL_INT8: return "int8";
    case IDL_SHORT: case IDL_INT16: return "int16";
    case IDL_USHORT: case IDL_UINT16: return "uint16";
    case IDL_LONG: case IDL_INT32: return "int32";
    case IDL_ULONG: case IDL_UINT32: return "uint32";
    case IDL_LLONG: case IDL_INT64: return "int64";
    case IDL_ULLONG: case IDL_UINT64: return "uint64";
    case IDL_FLOAT: return "float32";
    case IDL_DOUBLE: return "float64";
    default: return NULL;
  }
}
static uint32_t collect_reps(const void *node, const void **stack, size_t depth, bool bounded) {
  if (depth >= MAX_DEPTH) return 0;
  if (idl_is_forward(node)) node = ((const idl_forward_t *)node)->type_spec;
  if (!node) return 0;
  for (size_t i = 0; i < depth; ++i)
    if (stack[i] == node) return IDL_DATAREPRESENTATION_FLAG_XCDR1 | IDL_DATAREPRESENTATION_FLAG_XCDR2;
  stack[depth] = node;
  if (idl_is_alias(node)) return collect_reps(idl_type_spec(node), stack, depth + 1, bounded);
  if (idl_is_union(node)) {
    const idl_union_t *u = node;
    uint32_t mask = idl_allowable_data_representations(u);
    if (!bounded && u->extensibility.value == IDL_APPENDABLE) mask &= IDL_DATAREPRESENTATION_FLAG_XCDR2;
    for (const idl_case_t *c = u->cases; c; c = idl_next(c)) mask &= collect_reps(c->type_spec, stack, depth + 1, false);
    return mask;
  }
  if (idl_is_sequence(node)) return collect_reps(((const idl_sequence_t *)node)->type_spec, stack, depth + 1, false);
  if (!idl_is_struct(node)) return IDL_DATAREPRESENTATION_FLAG_XCDR1 | IDL_DATAREPRESENTATION_FLAG_XCDR2;
  const idl_struct_t *s = node;
  uint32_t reps = idl_allowable_data_representations(s);
  if (!bounded && s->extensibility.value == IDL_APPENDABLE) reps &= IDL_DATAREPRESENTATION_FLAG_XCDR2;
  if (s->inherit_spec) reps &= collect_reps(s->inherit_spec->base, stack, depth + 1, bounded);
  for (const idl_member_t *m = s->members; m; m = idl_next(m)) reps &= collect_reps(m->type_spec, stack, depth + 1, m->optional.value);
  return reps & (IDL_DATAREPRESENTATION_FLAG_XCDR1 | IDL_DATAREPRESENTATION_FLAG_XCDR2);
}
static uint32_t supported_representations(const void *node) {
  const void *stack[MAX_DEPTH];
  return collect_reps(node, stack, 0, true);
}
static const idl_struct_t *base_struct(const idl_struct_t *s) {
  return s->inherit_spec ? idl_strip(s->inherit_spec->base, IDL_STRIP_ALIASES | IDL_STRIP_FORWARD) : NULL;
}
static void emit_type(struct context *, ts_buffer_t *, const void *, const idl_declarator_t *, bool, size_t);
// Inherited members share the derived type's CDR body and delimiter.
static void emit_fields(struct context *ctx, ts_buffer_t *out, const idl_struct_t *s, bool schema, size_t depth, bool *first) {
  if (depth >= MAX_DEPTH) { fail(ctx, s, "excessive inheritance depth"); return; }
  if (s->inherit_spec) emit_fields(ctx, out, base_struct(s), schema, depth + 1, first);
  for (const idl_member_t *m = s->members; m; m = idl_next(m)) {
    if (m->min.annotation || m->max.annotation || m->value.annotation || m->try_construct.annotation) {
      fail(ctx, m, "custom bounds, defaults and try_construct policies are unsupported"); return;
    }
    for (const idl_declarator_t *d = m->declarators; d; d = idl_next(d)) {
      if (!*first) ts_append(out, schema ? "," : "; ");
      *first = false;
      if (schema) ts_append(out, "{\"name\":");
      ts_quote(out, idl_identifier(d));
      if (m->optional.value) ts_append(out, schema ? ",\"optional\":true" : "?");
      if (schema && m->external.value) ts_append(out, ",\"external\":true");
      if (schema && m->key.value) ts_append(out, ",\"key\":true");
      if (schema) ts_append(out, ",\"id\":%u,\"mustUnderstand\":%s,\"type\":", d->id.value, m->must_understand.value ? "true" : "false");
      else ts_append(out, ": ");
      ctx->optional_edge[depth - 1] = m->optional.value;
      emit_type(ctx, out, m->type_spec, d, schema, depth);
      ctx->optional_edge[depth - 1] = false;
      if (schema) ts_append(out, "}");
    }
  }
}
static void emit_struct(struct context *ctx, ts_buffer_t *out, const idl_struct_t *s, bool schema, size_t depth) {
  const uint32_t reps = supported_representations(s);
  // libidl validates pragma key paths and marks their members before generation.
  if (!reps) { fail(ctx, s, "type has no supported common representation"); return; }
  if (!s->members && !s->inherit_spec) { fail(ctx, s, "empty structs are unsupported"); return; }
  if (schema) {
    const char *ext = s->extensibility.value == IDL_MUTABLE ? "mutable" : s->extensibility.value == IDL_APPENDABLE ? "appendable" : "final";
    ts_append(out, "{\"kind\":\"struct\",\"extensibility\":\"%s\",\"representations\":[", ext);
    if (reps & IDL_DATAREPRESENTATION_FLAG_XCDR1) ts_append(out, "\"xcdr1\"");
    if (reps == (IDL_DATAREPRESENTATION_FLAG_XCDR1 | IDL_DATAREPRESENTATION_FLAG_XCDR2)) ts_append(out, ",");
    if (reps & IDL_DATAREPRESENTATION_FLAG_XCDR2) ts_append(out, "\"xcdr2\"");
    ts_append(out, "],\"typeName\":\"");
    qualified(out, s, "::");
    ts_append(out, "\",\"fields\":[");
  } else ts_append(out, "{ ");
  bool first = true;
  emit_fields(ctx, out, s, schema, depth, &first);
  ts_append(out, schema ? "]}" : " }");
}
static void emit_literal(struct context *ctx, ts_buffer_t *out, const void *expr, bool schema) {
  if (idl_is_enumerator(expr)) {
    ts_append(out, "%d", ((const idl_enumerator_t *)expr)->value.value);
    return;
  }
  const idl_literal_t *l = expr;
  switch (idl_type(expr)) {
    case IDL_CHAR: ts_append(out, "%u", (unsigned)(unsigned char)l->value.chr); break;
    case IDL_BOOL: ts_append(out, "%s", l->value.bln ? "true" : "false"); break;
    case IDL_INT8: ts_append(out, "%d", l->value.int8); break;
    case IDL_OCTET: case IDL_UINT8: ts_append(out, "%u", (unsigned)l->value.uint8); break;
    case IDL_SHORT: case IDL_INT16: ts_append(out, "%d", l->value.int16); break;
    case IDL_USHORT: case IDL_UINT16: ts_append(out, "%u", (unsigned)l->value.uint16); break;
    case IDL_LONG: case IDL_INT32: ts_append(out, "%d", l->value.int32); break;
    case IDL_ULONG: case IDL_UINT32: ts_append(out, "%u", l->value.uint32); break;
    case IDL_LLONG: case IDL_INT64: ts_append(out, schema ? "\"%lld\"" : "%lldn", (long long)l->value.int64); break;
    case IDL_ULLONG: case IDL_UINT64: ts_append(out, schema ? "\"%llu\"" : "%llun", (unsigned long long)l->value.uint64); break;
    case IDL_FLOAT: ts_append(out, "%.9g", (double)l->value.flt); break;
    case IDL_DOUBLE: ts_append(out, "%.17g", l->value.dbl); break;
    case IDL_STRING: ts_quote(out, l->value.str); break;
    default: fail(ctx, expr, "unsupported IDL constant or label");
  }
}

// Finite discriminators can exclude every explicit label from the default arm.
static void emit_fallback(struct context *ctx, ts_buffer_t *out, const idl_union_t *u, size_t depth) {
  const void *disc = u->switch_type_spec->type_spec;
  const void *base = idl_unalias(disc);
  if (!idl_is_enum(base) && idl_type(base) != IDL_BOOL) {
    emit_type(ctx, out, disc, NULL, false, depth);
    return;
  }
  ts_append(out, "Exclude<");
  emit_type(ctx, out, disc, NULL, false, depth);
  ts_append(out, ", never");
  for (const idl_case_t *c = u->cases; c; c = idl_next(c)) {
    for (const idl_case_label_t *l = c->labels; l; l = idl_next(l)) {
      if (idl_is_default_case_label(l)) continue;
      ts_append(out, " | ");
      emit_literal(ctx, out, l->const_expr, false);
    }
  }
  ts_append(out, ">");
}

static void emit_union(struct context *ctx, ts_buffer_t *out, const idl_union_t *u, bool schema, size_t depth) {
  const idl_switch_type_spec_t *disc = u->switch_type_spec;
  // Cyclone 11.1 loses the numeric value of wchar case labels in its AST.
  if (idl_type(idl_unalias(disc->type_spec)) == IDL_WCHAR) {
    fail(ctx, disc, "wchar union discriminators are unsupported by the IDL frontend"); return;
  }
  const uint32_t reps = supported_representations(u);
  if (!reps || disc->try_construct.annotation) {
    fail(ctx, u, "unsupported union representation or try_construct"); return;
  }
  if (schema) {
    ts_append(out, "{\"kind\":\"union\",\"typeName\":\"");
    qualified(out, u, "::");
    ts_append(out, "\",\"extensibility\":\"%s\",\"representations\":[",
      u->extensibility.value == IDL_MUTABLE ? "mutable" : u->extensibility.value == IDL_APPENDABLE ? "appendable" : "final");
    if (reps & IDL_DATAREPRESENTATION_FLAG_XCDR1) ts_append(out, "\"xcdr1\"");
    if (reps & IDL_DATAREPRESENTATION_FLAG_XCDR2) ts_append(out, "%s\"xcdr2\"", reps & IDL_DATAREPRESENTATION_FLAG_XCDR1 ? "," : "");
    ts_append(out, "],\"key\":%s,\"discriminator\":", disc->key.value ? "true" : "false");
    emit_type(ctx, out, disc->type_spec, NULL, true, depth);
    ts_append(out, ",\"cases\":[");
  }
  bool has_default = false;
  for (const idl_case_t *c = u->cases; c; c = idl_next(c)) {
    if (c->try_construct.annotation || c->min.annotation || c->max.annotation) {
      fail(ctx, c, "unsupported union case annotations"); return;
    }
    if (c != u->cases) ts_append(out, schema ? "," : " | ");
    if (schema) {
      ts_append(out, "{\"name\":");
      ts_quote(out, idl_identifier(c->declarator));
      if (c->external.value) ts_append(out, ",\"external\":true");
      ts_append(out, ",\"id\":%u,\"labels\":[", c->declarator->id.value);
    } else ts_append(out, "{ discriminator: ");
    bool first = true, fallback = false;
    for (const idl_case_label_t *l = c->labels; l; l = idl_next(l)) {
      if (idl_is_default_case_label(l)) { fallback = has_default = true; continue; }
      const int64_t label = idl_case_label_intvalue(l);
      const idl_type_t kind = idl_type(l->const_expr);
      if (label < INT32_MIN || label > INT32_MAX ||
          ((kind == IDL_UINT64 || kind == IDL_ULLONG) && label < 0)) ctx->wide_labels = true;
      if (!first) ts_append(out, schema ? "," : " | ");
      emit_literal(ctx, out, l->const_expr, schema);
      first = false;
    }
    if (schema) ts_append(out, "],\"default\":%s,\"type\":", fallback ? "true" : "false");
    else {
      if (fallback) {
        if (!first) ts_append(out, " | ");
        emit_fallback(ctx, out, u, depth);
      }
      ts_append(out, "; value: ");
    }
    emit_type(ctx, out, c->type_spec, c->declarator, schema, depth);
    ts_append(out, "}");
  }
  if (schema) ts_append(out, "]}");
  else if (!has_default && u->unused_labels) {
    ts_append(out, " | { discriminator: ");
    emit_fallback(ctx, out, u, depth);
    ts_append(out, "; value?: never }");
  }
}

static void emit_enum(ts_buffer_t *out, const idl_enum_t *e, bool schema) {
  if (schema) {
    ts_append(out, "{\"kind\":\"enum\",\"typeName\":\"");
    qualified(out, e, "::");
    ts_append(out, "\",\"bitBound\":%u,\"defaultValue\":%d,\"extensibility\":\"%s\",\"literals\":{",
      (unsigned)e->bit_bound.value, e->default_enumerator->value.value,
      e->extensibility.value == IDL_APPENDABLE ? "appendable" : "final");
  } else ts_append(out, "{");
  for (const idl_enumerator_t *v = e->enumerators; v; v = idl_next(v)) {
    if (v != e->enumerators) ts_append(out, ",");
    ts_quote(out, idl_identifier(v));
    ts_append(out, ":%d", v->value.value);
  }
  ts_append(out, schema ? "}}" : "}");
}

static void emit_mask(ts_buffer_t *out, const idl_bitmask_t *mask, bool schema) {
  if (schema) {
    ts_append(out, "{\"kind\":\"bitmask\",\"typeName\":\"");
    qualified(out, mask, "::");
    ts_append(out, "\",\"bitBound\":%u,\"extensibility\":\"%s\",\"positions\":{",
      (unsigned)mask->bit_bound.value, mask->extensibility.value == IDL_APPENDABLE ? "appendable" : "final");
  } else ts_append(out, "{");
  for (const idl_bit_value_t *v = mask->bit_values; v; v = idl_next(v)) {
    if (v != mask->bit_values) ts_append(out, ",");
    ts_quote(out, idl_identifier(v));
    if (schema) ts_append(out, ":%u", (unsigned)v->position.value);
    else ts_append(out, ":%llu%s", 1ULL << v->position.value, mask->bit_bound.value > 32 ? "n" : "");
  }
  ts_append(out, schema ? "}}" : "}");
}

static void emit_type(struct context *ctx, ts_buffer_t *out, const void *node,
                      const idl_declarator_t *decl, bool schema, size_t depth) {
  if (ctx->status) return;
  if (depth >= MAX_DEPTH) { fail(ctx, node, "type nesting exceeds 128 levels"); return; }
  if (decl && decl->const_expr) {
    uint32_t length = 1;
    size_t rank = 0;
    for (const idl_literal_t *dim = decl->const_expr; dim; dim = idl_next(dim)) {
      if (!dim->value.uint32 || dim->value.uint32 > 1000000u / length || ++rank + depth >= MAX_DEPTH) {
        fail(ctx, decl, "array exceeds one million elements or maximum nesting depth"); return;
      }
      length *= dim->value.uint32;
      if (!schema) ts_append(out, "Array<");
    }
    if (schema) {
      ts_append(out, "{\"kind\":\"array\",\"length\":%u,", length);
      if (rank > 1) {
        ts_append(out, "\"dimensions\":[");
        for (const idl_literal_t *dim = decl->const_expr; dim; dim = idl_next(dim))
          ts_append(out, "%s%u", dim == decl->const_expr ? "" : ",", dim->value.uint32);
        ts_append(out, "],");
      }
      ts_append(out, "\"element\":");
    }
    emit_type(ctx, out, node, NULL, schema, depth + rank);
    ts_append(out, schema ? "}" : ">");
    if (!schema && idl_type(idl_strip(node, IDL_STRIP_ALIASES)) == IDL_OCTET)
      ts_append(out, " | globalThis.Uint8Array");
    if (!schema) for (size_t i = 1; i < rank; ++i) ts_append(out, ">");
    return;
  }
  if (idl_is_forward(node)) {
    const void *definition = ((const idl_forward_t *)node)->type_spec;
    if (!definition) { fail(ctx, node, "unresolved forward declaration"); return; }
    node = definition;
  }
  if (idl_is_struct(node) || idl_is_union(node)) {
    for (size_t i = 0; i < depth; ++i) {
      if (ctx->stack[i] != node) continue;
      bool indirect = false;
      for (size_t j = i; j < depth; ++j)
        if (ctx->optional_edge[j] || (ctx->stack[j] && idl_is_sequence(ctx->stack[j]))) indirect = true;
      if (!indirect) { fail(ctx, node, "recursive members require a sequence or optional member"); return; }
      if (schema) {
        ts_append(out, "{\"kind\":\"ref\",\"typeName\":\"");
        qualified(out, node, "::");
        ts_append(out, "\"}");
      } else qualified(out, node, "_");
      return;
    }
  }
  if (idl_is_bitmask(node)) {
    if (schema) emit_mask(out, node, true);
    else qualified(out, node, "_");
    return;
  }
  if (idl_is_alias(node)) {
    if (schema) emit_type(ctx, out, idl_type_spec(node), node, true, depth + 1);
    else qualified(out, node, "_");
    return;
  }
  if (idl_is_enum(node)) {
    if (schema) emit_enum(out, node, true);
    else qualified(out, node, "_");
    return;
  }
  if (idl_is_union(node)) {
    if (!schema && depth) { qualified(out, node, "_"); return; }
    ctx->stack[depth] = node;
    emit_union(ctx, out, node, schema, depth + 1);
    ctx->stack[depth] = NULL;
    return;
  }
  const char *kind = primitive(node);
  if (kind) {
    if (schema && idl_type(node) == IDL_CHAR) ts_append(out, "{\"kind\":\"uint8\",\"char8\":true}");
    else if (schema && idl_type(node) == IDL_OCTET) ts_append(out, "{\"kind\":\"uint8\",\"octet\":true}");
    else if (schema) ts_append(out, "{\"kind\":\"%s\"}", kind);
    else ts_append(out, "%s", strcmp(kind, "boolean") == 0 ? "boolean" :
      (strcmp(kind, "int64") == 0 || strcmp(kind, "uint64") == 0) ? "bigint" : "number");
    return;
  }
  if (idl_is_xstring(node)) {
    uint32_t bound = idl_bound(node);
    if (bound > 1000000u) { fail(ctx, node, "string bound exceeds one million units"); return; }
    if (schema) {
      ts_append(out, "{\"kind\":\"%s\"", idl_is_wstring(node) ? "wstring" : "string");
      if (bound) ts_append(out, ",\"bound\":%u", bound);
      ts_append(out, "}");
    } else ts_append(out, "string");
    return;
  }
  if (idl_is_sequence(node)) {
    const idl_sequence_t *seq = node;
    if (seq->maximum > 1000000u || seq->elem_try_construct.annotation) { fail(ctx, node, "sequence bound or element policy is unsupported"); return; }
    if (schema) {
      ts_append(out, "{\"kind\":\"sequence\"");
      if (seq->maximum) ts_append(out, ",\"bound\":%u", seq->maximum);
      ts_append(out, ",\"element\":");
    } else ts_append(out, "Array<");
    ctx->stack[depth] = node;
    emit_type(ctx, out, seq->type_spec, NULL, schema, depth + 1);
    ctx->stack[depth] = NULL;
    ts_append(out, schema ? "}" : ">");
    if (!schema && idl_type(idl_strip(seq->type_spec, IDL_STRIP_ALIASES)) == IDL_OCTET)
      ts_append(out, " | globalThis.Uint8Array");
    return;
  }
  if (idl_is_struct(node)) {
    ctx->stack[depth] = node;
    emit_struct(ctx, out, node, schema, depth + 1);
    ctx->stack[depth] = NULL; return;
  }
  fail(ctx, node, "unsupported IDL type in TypeScript mapping");
}
static bool reserve_name(struct context *ctx, const void *node, const char *name) {
  static const char *reserved[] = { "TypeSupport", "createTypeSupport", "Partial", "Pick", "Exclude", "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete", "do", "else", "enum", "export", "extends", "false", "finally", "for", "function", "if", "implements", "import", "in", "instanceof", "interface", "let", "new", "null", "package", "private", "protected", "public", "return", "static", "super", "switch", "this", "throw", "true", "try", "typeof", "var", "void", "while", "with", "yield", "await" };
  for (size_t i = 0; i < sizeof(reserved) / sizeof(*reserved); i++)
    if (strcmp(name, reserved[i]) == 0) { fail(ctx, node, "generated TypeScript identifier is reserved"); return false; }
  for (size_t i = 0; i < ctx->count; i++)
    if (strcmp(name, ctx->names[i]) == 0) { fail(ctx, node, "generated TypeScript identifier collision"); return false; }
  char **names = realloc(ctx->names, (ctx->count + 1) * sizeof(*names));
  if (!names) { ctx->status = IDL_RETCODE_NO_MEMORY; return false; }
  ctx->names = names;
  size_t size = strlen(name) + 1;
  ctx->names[ctx->count] = malloc(size);
  if (!ctx->names[ctx->count]) { ctx->status = IDL_RETCODE_NO_MEMORY; return false; }
  memcpy(ctx->names[ctx->count++], name, size); return true;
}
static void append_hex(ts_buffer_t *out, const unsigned char *data, size_t size) {
  static const char digits[] = "0123456789abcdef";
  char chunk[1025];
  while (size && !out->status) {
    size_t n = size > 512 ? 512 : size;
    for (size_t i = 0; i < n; ++i) {
      chunk[2*i] = digits[data[i] >> 4];
      chunk[2*i + 1] = digits[data[i] & 15];
    }
    chunk[2*n] = 0;
    ts_append(out, "%s", chunk);
    data += n;
    size -= n;
  }
}

// Reuse idlc's canonical Minimal and Complete TypeObjects, including dependencies.
static void append_xtypes(struct context *ctx, ts_buffer_t *out, const void *node) {
  if (!ctx->config->generate_type_info || !ctx->config->generate_typeinfo_typemap) return;
  // TypeObject case labels are signed 32-bit, even for 64-bit discriminators.
  if (ctx->wide_labels) {
    fprintf(stderr, "idlts: omitting XTypes for %s because a union label exceeds int32\n", idl_identifier(node));
    return;
  }
  idl_typeinfo_typemap_t meta = {0};
  ctx->status = ctx->config->generate_typeinfo_typemap(ctx->pstate, node, &meta);
  if (ctx->status) return;
  ts_append(out, ", {\"typeInformation\":\"");
  append_hex(out, meta.typeinfo, meta.typeinfo_size);
  ts_append(out, "\",\"typeMapping\":\"");
  append_hex(out, meta.typemap, meta.typemap_size);
  ts_append(out, "\"}");
  idl_free(meta.typeinfo);
  idl_free(meta.typemap);
}

static void declaration(struct context *ctx, const void *node) {
  ts_buffer_t name = {0}, full = {0}, schema = {0}, type = {0}, support = {0};
  qualified(&name, node, "_"); qualified(&full, node, "::");
  if (name.status || full.status) { ctx->status = IDL_RETCODE_NO_MEMORY; goto done; }
  if (idl_is_const(node)) {
    if (!reserve_name(ctx, node, name.data)) goto done;
    const idl_const_t *constant = node;
    emit_literal(ctx, &type, constant->const_expr, false);
    if (type.status) { ctx->status = type.status; goto done; }
    if (!ctx->status) {
      ts_append(ctx->ts, "export const %s = %s;\n\n", name.data, type.data);
      ts_append(ctx->js, "export const %s = %s;\n\n", name.data, type.data);
    }
    goto done;
  }
  if (idl_is_bitmask(node)) {
    if (!reserve_name(ctx, node, name.data)) goto done;
    const idl_bitmask_t *mask = node;
    emit_mask(&type, mask, false);
    if (type.status) { ctx->status = type.status; goto done; }
    ts_append(ctx->ts, "export const %s = %s as const;\nexport type %s = %s;\n\n",
      name.data, type.data, name.data, mask->bit_bound.value > 32 ? "bigint" : "number");
    ts_append(ctx->js, "export const %s = Object.freeze(%s);\n\n", name.data, type.data);
    goto done;
  }
  if (idl_is_enum(node) || idl_is_alias(node)) {
    if (!reserve_name(ctx, node, name.data)) goto done;
    if (idl_is_enum(node)) {
      emit_enum(&type, node, false);
      if (!type.status) {
        ts_append(ctx->ts, "export const %s = %s as const;\nexport type %s = typeof %s[keyof typeof %s];\n\n", name.data, type.data, name.data, name.data, name.data);
        ts_append(ctx->js, "export const %s = Object.freeze(%s);\n\n", name.data, type.data);
      }
    } else {
      emit_type(ctx, &type, idl_type_spec(node), node, false, 0);
      if (!ctx->status && !type.status) ts_append(ctx->ts, "export type %s = %s;\n\n", name.data, type.data);
    }
    if (type.status) ctx->status = type.status;
    goto done;
  }
  ts_append(&support, "%sType", name.data);
  if (support.status) { ctx->status = support.status; goto done; }
  if (!reserve_name(ctx, node, name.data) || !reserve_name(ctx, node, support.data)) goto done;
  ctx->wide_labels = false;
  emit_type(ctx, &schema, node, NULL, true, 0);
  emit_type(ctx, &type, node, NULL, false, 0);
  if (!ctx->status && !schema.status && !type.status) append_xtypes(ctx, &schema, node);
  if (ctx->status || schema.status || type.status) {
    if (!ctx->status) ctx->status = schema.status ? schema.status : type.status;
    goto done;
  }
  ts_append(ctx->ts, "export type %s = %s;\nexport const %s: TypeSupport<%s", name.data, type.data, support.data, name.data);
  if (idl_is_union(node) && ((const idl_union_t *)node)->switch_type_spec->key.value)
    ts_append(ctx->ts, ", Partial<%s> & Pick<%s, \"discriminator\">", name.data, name.data);
  bool first_key = true;
  for (const idl_struct_t *s = idl_is_struct(node) ? node : NULL; s; s = base_struct(s)) {
    for (const idl_member_t *m = s->members; m; m = idl_next(m)) {
      if (!m->key.value) continue;
      for (const idl_declarator_t *d = m->declarators; d; d = idl_next(d)) {
        if (first_key) ts_append(ctx->ts, ", Partial<%s> & Pick<%s, ", name.data, name.data);
        else ts_append(ctx->ts, " | ");
        ts_quote(ctx->ts, idl_identifier(d));
        first_key = false;
      }
    }
  }
  ts_append(ctx->ts, first_key ? "> = createTypeSupport(" : ">> = createTypeSupport(");
  ts_quote(ctx->ts, full.data); ts_append(ctx->ts, ", %s);\n\n", schema.data);
  ts_append(ctx->js, "export const %s = createTypeSupport(", support.data);
  ts_quote(ctx->js, full.data); ts_append(ctx->js, ", %s);\n\n", schema.data);
done:
  free(name.data); free(full.data); free(schema.data); free(type.data); free(support.data);
}
static void definitions(struct context *ctx, const void *list, size_t depth) {
  if (depth >= MAX_DEPTH) { fail(ctx, list, "module nesting exceeds 128 levels"); return; }
  for (const void *node = list; node && !ctx->status; node = idl_next(node)) {
    if (idl_is_module(node)) definitions(ctx, ((const idl_module_t *)node)->definitions, depth + 1);
    else if (idl_is_forward(node)) continue;
    else if (idl_is_struct(node) || idl_is_union(node) || idl_is_enum(node) || idl_is_bitmask(node) || idl_is_const(node)) declaration(ctx, node);
    else if (idl_is_typedef(node)) {
      for (const idl_declarator_t *d = ((const idl_typedef_t *)node)->declarators; d; d = idl_next(d)) declaration(ctx, d);
    }
    else fail(ctx, node, "unsupported IDL declaration");
  }
}
idl_retcode_t ts_generate_types(const idl_pstate_t *pstate, const idlc_generator_config_t *config, const char *runtime, ts_buffer_t *ts, ts_buffer_t *js) {
  struct context ctx = { .pstate = pstate, .config = config, .ts = ts, .js = js };
  ts_buffer_t header = {0};
  ts_append(&header, "// Generated by Cyclone DDS idlc -l ts. Do not edit.\nimport { createTypeSupport } from ");
  ts_quote(&header, runtime); ts_append(&header, ";\n");
  if (header.status) { free(header.data); return header.status; }
  ts_append(ts, "%simport type { GeneratedTypeSupport as TypeSupport } from ", header.data); ts_quote(ts, runtime); ts_append(ts, ";\n\n");
  ts_append(js, "%s\n", header.data); free(header.data);
  definitions(&ctx, pstate->root, 0);
  if (!ctx.status && !ctx.count) fail(&ctx, pstate->root, "expected at least one type");
  for (size_t i = 0; i < ctx.count; i++) free(ctx.names[i]);
  free(ctx.names);
  return ctx.status ? ctx.status : ts->status ? ts->status : js->status;
}
