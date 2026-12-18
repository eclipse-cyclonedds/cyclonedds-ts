// Build Cyclone's native descriptor only for keyed topics. The core then owns
// key extraction, canonical hashes, instance matching and key-only messages.
#pragma once
#include "sertype.h"
#include <napi.h>
#include <memory>
#include <map>
#include <vector>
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
inline dds_dynamic_type_kind_t typeKind(Napi::Object schema, const std::string &kind) {
  static const std::map<std::string, dds_dynamic_type_kind_t> kinds = {
    {"boolean", DDS_DYNAMIC_BOOLEAN}, {"int8", DDS_DYNAMIC_INT8}, {"uint8", DDS_DYNAMIC_UINT8},
    {"int16", DDS_DYNAMIC_INT16}, {"uint16", DDS_DYNAMIC_UINT16}, {"int32", DDS_DYNAMIC_INT32},
    {"uint32", DDS_DYNAMIC_UINT32}, {"int64", DDS_DYNAMIC_INT64}, {"uint64", DDS_DYNAMIC_UINT64},
    {"float32", DDS_DYNAMIC_FLOAT32}, {"float64", DDS_DYNAMIC_FLOAT64}, {"string", DDS_DYNAMIC_STRING8},
    {"bitmask", DDS_DYNAMIC_BITMASK}, {"enum", DDS_DYNAMIC_ENUMERATION}, {"union", DDS_DYNAMIC_UNION},
    {"array", DDS_DYNAMIC_ARRAY}, {"sequence", DDS_DYNAMIC_SEQUENCE}, {"struct", DDS_DYNAMIC_STRUCTURE}
  };
  if (kind == "uint8" && schema.Get("octet").ToBoolean().Value()) return DDS_DYNAMIC_BYTE;
  if (kind == "uint8" && schema.Get("char8").ToBoolean().Value()) return DDS_DYNAMIC_CHAR8;
  return kinds.at(kind);
}
// Parent definitions stay alive until their member types have been added.
// A sequence can refer back to a type that is still under construction.
struct Ancestor {
  const std::string &name;
  dds_dynamic_type_t *type;
  const Ancestor *parent;
};
inline dds_dynamic_type_t build(dds_entity_t participant, Napi::Object schema, std::string name,
                                unsigned depth, const Ancestor *parents = nullptr) {
  if (depth > 128) throw std::invalid_argument("Excessive DDS type nesting");
  const auto kind = schema.Get("kind").As<Napi::String>().Utf8Value();
  dds_dynamic_type_descriptor_t desc{};
  if (kind == "ref") {
    const auto target = schema.Get("typeName").As<Napi::String>().Utf8Value();
    for (auto *p = parents; p; p = p->parent)
      if (p->name == target) return dds_dynamic_type_ref(p->type);
    throw std::invalid_argument("Unknown recursive DDS type " + target);
  }
  desc.kind = typeKind(schema, kind);
  if (depth && schema.Has("typeName")) name = schema.Get("typeName").As<Napi::String>().Utf8Value();
  desc.name = name.c_str();
  auto limit = schema.Get(kind == "array" ? "length" : "bound");
  uint32_t bound = limit.IsUndefined() ? 0 : limit.As<Napi::Number>().Uint32Value();
  if (bound) { desc.num_bounds = 1; desc.bounds = &bound; }
  if (kind == "array" || kind == "sequence") {
    desc.element_type.kind = DDS_DYNAMIC_TYPE_KIND_DEFINITION;
    desc.element_type.type.type = build(participant, schema.Get("element").As<Napi::Object>(), name + "_element", depth + 1, parents);
  }
  if (kind == "union") {
    auto disc = schema.Get("discriminator").As<Napi::Object>();
    const auto discKind = disc.Get("kind").As<Napi::String>().Utf8Value();
    if (discKind == "enum") {
      desc.discriminator_type.kind = DDS_DYNAMIC_TYPE_KIND_DEFINITION;
      desc.discriminator_type.type.type = build(participant, disc, name + "_disc", depth + 1);
    } else {
      desc.discriminator_type.kind = DDS_DYNAMIC_TYPE_KIND_PRIMITIVE;
      desc.discriminator_type.type.primitive = typeKind(disc, discKind);
    }
  }
  DynamicType type(dds_dynamic_type_create(participant, desc));
  if (kind == "struct" || kind == "union" || kind == "enum" || kind == "bitmask") {
    const auto ext = schema.Get("extensibility");
    if (ext.IsString()) {
      const auto mode = ext.As<Napi::String>().Utf8Value();
      check(dds_dynamic_type_set_extensibility(&type.value, mode == "mutable" ? DDS_DYNAMIC_TYPE_EXT_MUTABLE :
        mode == "appendable" ? DDS_DYNAMIC_TYPE_EXT_APPENDABLE : DDS_DYNAMIC_TYPE_EXT_FINAL));
    }
  }
  if (kind == "bitmask") {
    auto positions = schema.Get("positions").As<Napi::Object>();
    auto names = positions.GetPropertyNames();
    check(dds_dynamic_type_set_bit_bound(&type.value, schema.Get("bitBound").As<Napi::Number>().Uint32Value()));
    for (uint32_t i = 0; i < names.Length(); ++i) {
      auto field = names.Get(i).As<Napi::String>().Utf8Value();
      auto pos = positions.Get(field).As<Napi::Number>().Uint32Value();
      check(dds_dynamic_type_add_bitmask_field(&type.value, field.c_str(), static_cast<uint16_t>(pos)));
    }
  }
  if (kind == "enum") {
    auto literals = schema.Get("literals").As<Napi::Object>();
    auto names = literals.GetPropertyNames();
    auto initial = schema.Get("defaultValue").As<Napi::Number>().Int32Value();
    check(dds_dynamic_type_set_bit_bound(&type.value, schema.Get("bitBound").As<Napi::Number>().Uint32Value()));
    for (uint32_t i = 0; i < names.Length(); ++i) {
      auto literal = names.Get(i).As<Napi::String>().Utf8Value();
      auto number = literals.Get(literal).As<Napi::Number>().Int32Value();
      check(dds_dynamic_type_add_enum_literal(&type.value, literal.c_str(),
        {DDS_DYNAMIC_ENUM_LITERAL_VALUE_EXPLICIT, number}, number == initial));
    }
  }
  if (kind == "struct" || kind == "union") {
    if (kind == "union" && schema.Get("key").ToBoolean().Value())
      check(dds_dynamic_member_set_key(&type.value, DDS_DYNAMIC_MEMBER_ID_DISCRIMINATOR, true));
    const Ancestor current{name, &type.value, parents};
    const auto fields = schema.Get(kind == "union" ? "cases" : "fields").As<Napi::Array>();
    for (uint32_t i = 0; i < fields.Length(); ++i) {
      auto field = fields.Get(i).As<Napi::Object>();
      auto memberName = field.Get("name").As<Napi::String>().Utf8Value();
      dds_dynamic_member_descriptor_t member{};
      member.name = memberName.c_str();
      member.index = DDS_DYNAMIC_MEMBER_INDEX_END;
      member.id = field.Has("id") ? field.Get("id").As<Napi::Number>().Uint32Value() : i;
      std::vector<int32_t> labels;
      if (kind == "union") {
        auto values = field.Get("labels").As<Napi::Array>();
        for (uint32_t j = 0; j < values.Length(); ++j) {
          auto label = values.Get(j).ToNumber();
          if (label.DoubleValue() < INT32_MIN || label.DoubleValue() > UINT32_MAX)
            throw std::invalid_argument("Dynamic union labels must fit in 32 bits");
          labels.push_back(label.Int32Value());
        }
        member.num_labels = values.Length();
        member.labels = labels.data();
        member.default_label = field.Get("default").ToBoolean().Value();
      }
      member.type.kind = DDS_DYNAMIC_TYPE_KIND_DEFINITION;
      member.type.type.type = build(participant, field.Get("type").As<Napi::Object>(), name + "_" + memberName, depth + 1, &current);
      // add_member takes ownership of the child.
      check(dds_dynamic_type_add_member(&type.value, member));
      if (field.Get("optional").ToBoolean().Value()) check(dds_dynamic_member_set_optional(&type.value, member.id, true));
      if (field.Get("key").ToBoolean().Value()) check(dds_dynamic_member_set_key(&type.value, member.id, true));
      if (field.Get("mustUnderstand").ToBoolean().Value()) check(dds_dynamic_member_set_must_understand(&type.value, member.id, true));
    }
  }
  return dds_dynamic_type_ref(&type.value);
}
inline dds_entity_t topic(dds_entity_t participant, const std::string &name, const std::string &typeName, Napi::Object schema, const ddsts_metadata &meta, const dds_qos_t *qos) {
  DynamicType type(build(participant, schema, typeName, 0));
  dds_typeinfo_t *info = nullptr;
  check(dds_dynamic_type_register(&type.value, &info));
  std::unique_ptr<dds_typeinfo_t, decltype(&dds_free_typeinfo)> infoOwner(info, dds_free_typeinfo);
  dds_topic_descriptor_t *descriptor = nullptr;
  check(dds_create_topic_descriptor(DDS_FIND_SCOPE_LOCAL_DOMAIN, participant, info, 0, &descriptor));
  std::unique_ptr<dds_topic_descriptor_t, decltype(&dds_delete_topic_descriptor)> owner(descriptor, dds_delete_topic_descriptor);
  if (!descriptor->m_nkeys) throw std::invalid_argument("Expected a keyed DDS descriptor");
  // Retain the native key operations, but advertise the IDL compiler's exact
  // type identity (including aliases and annotations) when available.
  auto topicDescriptor = *descriptor;
  if (meta.info.sz) {
    if (!(descriptor->m_flagset & DDS_TOPIC_XTYPES_METADATA)) throw std::runtime_error("Missing native XTypes support");
    topicDescriptor.type_information = meta.info;
    topicDescriptor.type_mapping = meta.map;
  }
  return dds_create_topic(participant, &topicDescriptor, name.c_str(), qos, nullptr);
}
#else
inline dds_entity_t topic(dds_entity_t, const std::string &, const std::string &, Napi::Object, const ddsts_metadata &, const dds_qos_t *) {
  throw std::runtime_error("Keyed topics require Cyclone DDS with type library support");
}
#endif
}
