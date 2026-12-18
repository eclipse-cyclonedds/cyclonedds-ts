// Build Cyclone's native descriptor only for keyed topics. The core then owns
// key extraction, canonical hashes, instance matching and key-only messages.
#pragma once
#include <dds/dds.h>
#include <napi.h>
#include <memory>
#include <map>
#include <stdexcept>
#include <string>

namespace keyed {
#ifdef DDS_HAS_TYPELIB
inline void check(dds_return_t rc) {
  if (rc < 0) throw std::runtime_error(std::string("DDS keyed type: ") + dds_strretcode(rc));
}
struct DynamicType {
  dds_dynamic_type_t value;
  explicit DynamicType(dds_dynamic_type_t type) : value(type) { check(type.ret); }
  DynamicType(const DynamicType &) = delete;
  ~DynamicType() { dds_dynamic_type_unref(&value); }
};
inline dds_dynamic_type_t build(dds_entity_t participant, Napi::Object schema, std::string name, unsigned depth) {
  if (depth > 128) throw std::invalid_argument("Excessive DDS type nesting");
  const auto kind = schema.Get("kind").As<Napi::String>().Utf8Value();
  dds_dynamic_type_descriptor_t desc{};
  static const std::map<std::string, dds_dynamic_type_kind_t> kinds = {
    {"boolean", DDS_DYNAMIC_BOOLEAN}, {"int8", DDS_DYNAMIC_INT8}, {"uint8", DDS_DYNAMIC_UINT8},
    {"int16", DDS_DYNAMIC_INT16}, {"uint16", DDS_DYNAMIC_UINT16}, {"int32", DDS_DYNAMIC_INT32},
    {"uint32", DDS_DYNAMIC_UINT32}, {"int64", DDS_DYNAMIC_INT64}, {"uint64", DDS_DYNAMIC_UINT64},
    {"float32", DDS_DYNAMIC_FLOAT32}, {"float64", DDS_DYNAMIC_FLOAT64}, {"string", DDS_DYNAMIC_STRING8},
    {"array", DDS_DYNAMIC_ARRAY}, {"sequence", DDS_DYNAMIC_SEQUENCE}, {"struct", DDS_DYNAMIC_STRUCTURE}
  };
  desc.kind = kind == "uint8" && schema.Get("octet").ToBoolean().Value() ? DDS_DYNAMIC_BYTE : kinds.at(kind);
  if (depth && schema.Has("typeName")) name = schema.Get("typeName").As<Napi::String>().Utf8Value();
  desc.name = name.c_str();
  auto limit = schema.Get(kind == "array" ? "length" : "bound");
  uint32_t bound = limit.IsUndefined() ? 0 : limit.As<Napi::Number>().Uint32Value();
  if (bound) { desc.num_bounds = 1; desc.bounds = &bound; }
  if (kind == "array" || kind == "sequence") {
    desc.element_type.kind = DDS_DYNAMIC_TYPE_KIND_DEFINITION;
    desc.element_type.type.type = build(participant, schema.Get("element").As<Napi::Object>(), name + "_element", depth + 1);
  }
  DynamicType type(dds_dynamic_type_create(participant, desc));
  if (kind == "struct") {
    const auto ext = schema.Get("extensibility");
    if (ext.IsString()) {
      const auto mode = ext.As<Napi::String>().Utf8Value();
      check(dds_dynamic_type_set_extensibility(&type.value, mode == "mutable" ? DDS_DYNAMIC_TYPE_EXT_MUTABLE :
        mode == "appendable" ? DDS_DYNAMIC_TYPE_EXT_APPENDABLE : DDS_DYNAMIC_TYPE_EXT_FINAL));
    }
    const auto fields = schema.Get("fields").As<Napi::Array>();
    for (uint32_t i = 0; i < fields.Length(); ++i) {
      auto field = fields.Get(i).As<Napi::Object>();
      auto memberName = field.Get("name").As<Napi::String>().Utf8Value();
      dds_dynamic_member_descriptor_t member{};
      member.name = memberName.c_str();
      member.index = DDS_DYNAMIC_MEMBER_INDEX_END;
      member.id = field.Has("id") ? field.Get("id").As<Napi::Number>().Uint32Value() : i;
      member.type.kind = DDS_DYNAMIC_TYPE_KIND_DEFINITION;
      member.type.type.type = build(participant, field.Get("type").As<Napi::Object>(), name + "_" + memberName, depth + 1);
      // add_member takes ownership of the child.
      check(dds_dynamic_type_add_member(&type.value, member));
      if (field.Get("key").ToBoolean().Value()) check(dds_dynamic_member_set_key(&type.value, member.id, true));
      if (field.Get("mustUnderstand").ToBoolean().Value()) check(dds_dynamic_member_set_must_understand(&type.value, member.id, true));
    }
  }
  return dds_dynamic_type_ref(&type.value);
}
inline dds_entity_t topic(dds_entity_t participant, const std::string &name, const std::string &typeName, Napi::Object schema) {
  DynamicType type(build(participant, schema, typeName, 0));
  dds_typeinfo_t *info = nullptr;
  check(dds_dynamic_type_register(&type.value, &info));
  std::unique_ptr<dds_typeinfo_t, decltype(&dds_free_typeinfo)> infoOwner(info, dds_free_typeinfo);
  dds_topic_descriptor_t *descriptor = nullptr;
  check(dds_create_topic_descriptor(DDS_FIND_SCOPE_LOCAL_DOMAIN, participant, info, 0, &descriptor));
  std::unique_ptr<dds_topic_descriptor_t, decltype(&dds_delete_topic_descriptor)> owner(descriptor, dds_delete_topic_descriptor);
  if (!descriptor->m_nkeys) throw std::invalid_argument("Expected a keyed DDS descriptor");
  return dds_create_topic(participant, descriptor, name.c_str(), nullptr, nullptr);
}
#else
inline dds_entity_t topic(dds_entity_t, const std::string &, const std::string &, Napi::Object) {
  throw std::runtime_error("Keyed topics require Cyclone DDS with type library support");
}
#endif
}
