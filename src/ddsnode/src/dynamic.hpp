#pragma once

#if defined(DDS_HAS_TYPELIB) && defined(DDS_HAS_TYPE_DISCOVERY)
#include <dds/cdr/dds_cdrstream.h>
#include <dds/ddsi/ddsi_typelib.h>
#include <dds/ddsi/ddsi_xt_typemap.h>
#include <dds/ddsrt/heap.h>
#include <map>

namespace dynamic {
constexpr uint32_t maxMetadata = 16u * 1024u * 1024u;

// The matching core wraps each generated XTypes struct as its opaque DDS
// handle's sole member (ddsi__xt_impl.h). Keep the casts in this adapter.
inline const ddsi_typeid_t *typeId(const DDS_XTypes_TypeIdentifier &id) {
  return reinterpret_cast<const ddsi_typeid_t *>(&id);
}
inline std::string hex(const unsigned char *data, size_t size) {
  static constexpr char digits[] = "0123456789abcdef";
  std::string result(size * 2, '0');
  for (size_t i = 0; i < size; ++i) {
    result[2 * i] = digits[data[i] >> 4];
    result[2 * i + 1] = digits[data[i] & 15];
  }
  return result;
}
inline void endpoint(Napi::Object out, const dds_typeinfo_t *info) {
  dds_ostreamLE_t stream{};
  stream.x.m_xcdr_version = DDSI_RTPS_CDR_ENC_VERSION_2;
  struct Output {
    dds_ostreamLE_t &stream;
    ~Output() { dds_ostreamLE_fini(&stream, &dds_cdrstream_default_allocator); }
  } output{stream};
  if (dds_stream_write_sampleLE(&stream, &dds_cdrstream_default_allocator, info, &DDS_XTypes_TypeInformation_cdrstream_desc)
      && stream.x.m_index <= maxMetadata)
    out.Set("typeInformation", hex(stream.x.m_buffer, stream.x.m_index));
}

class SchemaBuilder {
  using Id = DDS_XTypes_TypeIdentifier;
  Napi::Env env;
  struct CompareIds {
    bool operator()(const Id *a, const Id *b) const { return ddsi_typeid_compare(typeId(*a), typeId(*b)) < 0; }
  };
  std::map<const Id *, const DDS_XTypes_CompleteTypeObject *, CompareIds> objects;
  Napi::Array representations;
  std::vector<std::pair<const Id *, std::string>> ancestors;
  unsigned nodes = 0;
  static const char *extensibility(uint16_t flags) {
    if (flags & DDS_XTypes_IS_MUTABLE) return "mutable";
    if (flags & DDS_XTypes_IS_APPENDABLE) return "appendable";
    return "final";
  }
  Napi::Object kind(const char *name) {
    auto schema = Napi::Object::New(env);
    schema.Set("kind", name);
    return schema;
  }
  Napi::Object sequence(const Id &element, uint32_t bound, unsigned depth) {
    if (bound > 1000000) throw std::runtime_error("Dynamic sequence bound exceeds codec limit");
    auto schema = kind("sequence");
    if (bound) schema.Set("bound", bound);
    schema.Set("element", build(element, depth + 1));
    return schema;
  }
  template<class Bounds>
  Napi::Object array(const Id &element, const Bounds &bounds, unsigned depth) {
    if (!bounds._length || bounds._length > 128) throw std::runtime_error("Invalid dynamic array rank");
    uint32_t length = 1;
    auto dimensions = Napi::Array::New(env, bounds._length);
    for (uint32_t i = 0; i < bounds._length; ++i) {
      uint32_t bound = bounds._buffer[i];
      if (!bound || bound > 1000000 / length) throw std::runtime_error("Invalid dynamic array size");
      length *= bound;
      dimensions.Set(i, bound);
    }
    auto schema = kind("array");
    schema.Set("length", length);
    if (bounds._length > 1) schema.Set("dimensions", dimensions);
    schema.Set("element", build(element, depth + 1));
    return schema;
  }
  void flags(Napi::Object out, uint16_t flags) {
    if (flags & DDS_XTypes_IS_EXTERNAL) out.Set("external", true);
    if (flags & DDS_XTypes_IS_OPTIONAL) out.Set("optional", true);
    if (flags & DDS_XTypes_IS_KEY) out.Set("key", true);
    out.Set("mustUnderstand", bool(flags & DDS_XTypes_IS_MUST_UNDERSTAND));
  }
  const DDS_XTypes_CompleteTypeObject &lookup(const Id &id) {
    const auto found = objects.find(&id);
    if (found != objects.end()) return *found->second;
    throw std::runtime_error("Missing complete TypeObject for a dependency");
  }
  void property(Napi::Object object, const char *name, Napi::Value value) {
    object.DefineProperty(Napi::PropertyDescriptor::Value(name, value, napi_enumerable));
  }
  Napi::Object named(const char *kindName, const char *name, uint16_t flags) {
    auto schema = kind(kindName);
    schema.Set("typeName", name);
    schema.Set("extensibility", extensibility(flags));
    return schema;
  }
  Napi::Object aggregate(const Id &id, const DDS_XTypes_CompleteTypeObject &object, unsigned depth) {
    const bool structure = object._d == DDS_XTypes_TK_STRUCTURE;
    const auto *name = structure ? object._u.struct_type.header.detail.type_name : object._u.union_type.header.detail.type_name;
    for (const auto &ancestor : ancestors) {
      if (ddsi_typeid_compare(typeId(id), typeId(*ancestor.first)) == 0) {
        auto ref = kind("ref");
        ref.Set("typeName", ancestor.second);
        return ref;
      }
    }
    ancestors.emplace_back(&id, name);
    auto schema = named(structure ? "struct" : "union", name,
                        structure ? object._u.struct_type.struct_flags : object._u.union_type.union_flags);
    if (structure) {
      const auto &type = object._u.struct_type;
      auto fields = Napi::Array::New(env);
      uint32_t count = 0;
      if (type.header.base_type._d != DDS_XTypes_TK_NONE) {
        auto base = build(type.header.base_type, depth + 1);
        auto inherited = base.Get("fields");
        if (!inherited.IsArray()) throw std::runtime_error("Unsupported dynamic struct base");
        auto members = inherited.As<Napi::Array>();
        for (uint32_t i = 0; i < members.Length(); ++i) fields.Set(count++, members.Get(i));
      }
      for (uint32_t i = 0; i < type.member_seq._length; ++i) {
        const auto &member = type.member_seq._buffer[i];
        auto field = Napi::Object::New(env);
        field.Set("name", member.detail.name);
        field.Set("id", member.common.member_id);
        flags(field, member.common.member_flags);
        field.Set("type", build(member.common.member_type_id, depth + 1));
        fields.Set(count++, field);
      }
      schema.Set("fields", fields);
    } else {
      const auto &type = object._u.union_type;
      auto discriminator = build(type.discriminator.common.type_id, depth + 1);
      const auto discKind = discriminator.Get("kind").As<Napi::String>().Utf8Value();
      schema.Set("discriminator", discriminator);
      schema.Set("key", bool(type.discriminator.common.member_flags & DDS_XTypes_IS_KEY));
      auto cases = Napi::Array::New(env);
      for (uint32_t i = 0; i < type.member_seq._length; ++i) {
        const auto &member = type.member_seq._buffer[i];
        auto branch = Napi::Object::New(env);
        branch.Set("name", member.detail.name);
        branch.Set("id", member.common.member_id);
        if (member.common.member_flags & DDS_XTypes_IS_EXTERNAL) branch.Set("external", true);
        branch.Set("default", bool(member.common.member_flags & DDS_XTypes_IS_DEFAULT));
        branch.Set("type", build(member.common.type_id, depth + 1));
        if (member.common.label_seq._length > 1000000) throw std::runtime_error("Too many dynamic union labels");
        auto labels = Napi::Array::New(env);
        for (uint32_t j = 0; j < member.common.label_seq._length; ++j) {
          const auto label = member.common.label_seq._buffer[j];
          if (discKind == "boolean") labels.Set(j, label != 0);
          else if (discKind == "int64") labels.Set(j, std::to_string(label));
          else if (discKind == "uint64") labels.Set(j, std::to_string(static_cast<uint32_t>(label)));
          else if (discKind == "uint32") labels.Set(j, static_cast<uint32_t>(label));
          else labels.Set(j, label);
        }
        branch.Set("labels", labels);
        cases.Set(i, branch);
      }
      schema.Set("cases", cases);
    }
    ancestors.pop_back();
    return schema;
  }
public:
  SchemaBuilder(Napi::Env env, const DDS_XTypes_TypeMapping &map, Napi::Array reps)
    : env(env), representations(reps) {
    const auto &pairs = map.identifier_object_pair_complete;
    if (pairs._length > 10000) throw std::runtime_error("Too many dynamic TypeObjects");
    for (uint32_t i = 0; i < pairs._length; ++i) {
      const auto &pair = pairs._buffer[i];
      if (pair.type_object._d == DDS_XTypes_EK_COMPLETE)
        objects.emplace(&pair.type_identifier, &pair.type_object._u.complete);
    }
  }
  Napi::Object build(const Id &id, unsigned depth = 0) {
    if (depth > 128 || ++nodes > 10000) throw std::runtime_error("Dynamic schema exceeds codec limits");
    const char *primitive = nullptr;
    switch (id._d) {
      case DDS_XTypes_TK_BOOLEAN: primitive = "boolean"; break;
      case DDS_XTypes_TK_BYTE: case DDS_XTypes_TK_CHAR8: case DDS_XTypes_TK_UINT8: primitive = "uint8"; break;
      case DDS_XTypes_TK_INT8: primitive = "int8"; break;
      case DDS_XTypes_TK_INT16: primitive = "int16"; break;
      case DDS_XTypes_TK_UINT16: primitive = "uint16"; break;
      case DDS_XTypes_TK_INT32: primitive = "int32"; break;
      case DDS_XTypes_TK_UINT32: primitive = "uint32"; break;
      case DDS_XTypes_TK_INT64: primitive = "int64"; break;
      case DDS_XTypes_TK_UINT64: primitive = "uint64"; break;
      case DDS_XTypes_TK_FLOAT32: primitive = "float32"; break;
      case DDS_XTypes_TK_FLOAT64: primitive = "float64"; break;
      case DDS_XTypes_TK_CHAR16: primitive = "wchar"; break;
    }
    if (primitive) {
      auto schema = kind(primitive);
      if (id._d == DDS_XTypes_TK_BYTE) schema.Set("octet", true);
      if (id._d == DDS_XTypes_TK_CHAR8) schema.Set("char8", true);
      return schema;
    }
    switch (id._d) {
      case DDS_XTypes_TI_STRING8_SMALL: case DDS_XTypes_TI_STRING8_LARGE:
      case DDS_XTypes_TI_STRING16_SMALL: case DDS_XTypes_TI_STRING16_LARGE: {
        auto schema = kind(id._d >= DDS_XTypes_TI_STRING16_SMALL ? "wstring" : "string");
        uint32_t bound = id._d % 2 ? id._u.string_ldefn.bound : id._u.string_sdefn.bound;
        if (bound) schema.Set("bound", bound);
        return schema;
      }
      case DDS_XTypes_TI_PLAIN_SEQUENCE_SMALL: return sequence(*id._u.seq_sdefn.element_identifier, id._u.seq_sdefn.bound, depth);
      case DDS_XTypes_TI_PLAIN_SEQUENCE_LARGE: return sequence(*id._u.seq_ldefn.element_identifier, id._u.seq_ldefn.bound, depth);
      case DDS_XTypes_TI_PLAIN_ARRAY_SMALL: return array(*id._u.array_sdefn.element_identifier, id._u.array_sdefn.array_bound_seq, depth);
      case DDS_XTypes_TI_PLAIN_ARRAY_LARGE: return array(*id._u.array_ldefn.element_identifier, id._u.array_ldefn.array_bound_seq, depth);
      case DDS_XTypes_EK_COMPLETE: case DDS_XTypes_TI_STRONGLY_CONNECTED_COMPONENT: break;
      default: throw std::runtime_error("Unsupported dynamic TypeIdentifier kind " + std::to_string(id._d));
    }
    const auto &object = lookup(id);
    switch (object._d) {
      case DDS_XTypes_TK_ALIAS: return build(object._u.alias_type.body.common.related_type, depth + 1);
      case DDS_XTypes_TK_SEQUENCE: return sequence(object._u.sequence_type.element.common.type, object._u.sequence_type.header.common.bound, depth);
      case DDS_XTypes_TK_ARRAY: return array(object._u.array_type.element.common.type, object._u.array_type.header.common.bound_seq, depth);
      case DDS_XTypes_TK_STRUCTURE: case DDS_XTypes_TK_UNION: {
        auto schema = aggregate(id, object, depth);
        if (schema.Get("kind").As<Napi::String>().Utf8Value() == "union") schema.Set("representations", representations);
        return schema;
      }
      case DDS_XTypes_TK_ENUM: {
        const auto &type = object._u.enumerated_type;
        auto schema = named("enum", type.header.detail.type_name, type.enum_flags);
        schema.Set("bitBound", type.header.common.bit_bound);
        auto literals = Napi::Object::New(env);
        if (!type.literal_seq._length) throw std::runtime_error("Empty dynamic enum");
        schema.Set("defaultValue", type.literal_seq._buffer[0].common.value);
        for (uint32_t i = 0; i < type.literal_seq._length; ++i) {
          const auto &literal = type.literal_seq._buffer[i];
          property(literals, literal.detail.name, Napi::Number::New(env, literal.common.value));
          if (literal.common.flags & DDS_XTypes_IS_DEFAULT) schema.Set("defaultValue", literal.common.value);
        }
        schema.Set("literals", literals);
        return schema;
      }
      case DDS_XTypes_TK_BITMASK: {
        const auto &type = object._u.bitmask_type;
        auto schema = named("bitmask", type.header.detail.type_name, type.bitmask_flags);
        schema.Set("bitBound", type.header.common.bit_bound);
        auto positions = Napi::Object::New(env);
        for (uint32_t i = 0; i < type.flag_seq._length; ++i) {
          const auto &flag = type.flag_seq._buffer[i];
          property(positions, flag.detail.name, Napi::Number::New(env, flag.common.position));
        }
        schema.Set("positions", positions);
        return schema;
      }
      default: throw std::runtime_error("Unsupported dynamic TypeObject kind " + std::to_string(object._d));
    }
  }
};
} // namespace dynamic
#endif
