#pragma once

// Included inside the addon's private namespace. Copy all loan-backed data
// before returning to JS, including the separately allocated QoS values.
std::string identifier(const uint8_t (&bytes)[16]) {
  const char *digits = "0123456789abcdef";
  std::string result;
  result.reserve(32);
  for (auto byte : bytes) {
    result += digits[byte >> 4];
    result += digits[byte & 15];
  }
  return result;
}

Napi::Object discoveredQos(Napi::Env env, const dds_qos_t *qos) {
  auto out = Napi::Object::New(env);
  if (!qos) return out;
  char *name = nullptr;
  if (dds_qget_entity_name(qos, &name) && name) {
    std::unique_ptr<char, decltype(&dds_free)> owner(name, dds_free);
    out.Set("entityName", name);
  }
  auto bytes = [&](const char *key, auto getter) {
    void *data = nullptr;
    size_t size = 0;
    if (getter(qos, &data, &size)) {
      std::unique_ptr<void, decltype(&dds_free)> owner(data, dds_free);
      out.Set(key, size ? Napi::Buffer<uint8_t>::Copy(env, static_cast<uint8_t *>(data), size)
                        : Napi::Buffer<uint8_t>::New(env, 0));
    }
  };
  bytes("userData", dds_qget_userdata);
  bytes("groupData", dds_qget_groupdata);
  bytes("topicData", dds_qget_topicdata);
  struct Partitions {
    uint32_t count = 0;
    char **names = nullptr;
    ~Partitions() {
      for (uint32_t i = 0; i < count; ++i) dds_free(names[i]);
      dds_free(names);
    }
  } parts;
  if (dds_qget_partition(qos, &parts.count, &parts.names)) {
    auto names = Napi::Array::New(env, parts.count);
    for (uint32_t i = 0; i < parts.count; ++i) names.Set(i, parts.names[i]);
    out.Set("partitions", names);
  }
  dds_presentation_access_scope_kind_t scope;
  bool coherent, ordered;
  if (dds_qget_presentation(qos, &scope, &coherent, &ordered)) {
    auto presentation = Napi::Object::New(env);
    const char *names[] = {"instance", "topic", "group"};
    presentation.Set("accessScope", names[scope]);
    presentation.Set("coherentAccess", coherent);
    presentation.Set("orderedAccess", ordered);
    out.Set("presentation", presentation);
  }
  dds_reliability_kind_t reliability;
  dds_duration_t blocking;
  if (dds_qget_reliability(qos, &reliability, &blocking))
    out.Set("reliability", reliability == DDS_RELIABILITY_RELIABLE ? "reliable" : "best-effort");
  dds_durability_kind_t durability;
  if (dds_qget_durability(qos, &durability)) {
    const char *names[] = {"volatile", "transient-local", "transient", "persistent"};
    out.Set("durability", names[durability]);
  }
  return out;
}

void endpointIdentity(Napi::Object out, const dds_builtintopic_endpoint_t &peer) {
  out.Set("key", identifier(peer.key.v));
  out.Set("participantKey", identifier(peer.participant_key.v));
  out.Set("participantInstanceHandle", Napi::BigInt::New(out.Env(), static_cast<uint64_t>(peer.participant_instance_handle)));
  out.Set("topicName", peer.topic_name);
  out.Set("typeName", peer.type_name);
  out.Set("qos", discoveredQos(out.Env(), peer.qos));
#ifdef DDS_HAS_TYPELIB
  const dds_typeinfo_t *info = nullptr;
  if (dds_builtintopic_get_endpoint_type_info(const_cast<dds_builtintopic_endpoint_t *>(&peer), &info) == DDS_RETCODE_OK && info) {
    ddsi_typeid_str buffer;
    if (auto id = ddsi_typeinfo_minimal_typeid(info); id && !ddsi_typeid_is_none(id))
      out.Set("minimalTypeId", ddsi_make_typeid_str(&buffer, id));
    if (auto id = ddsi_typeinfo_complete_typeid(info); id && !ddsi_typeid_is_none(id)) {
      out.Set("completeTypeId", ddsi_make_typeid_str(&buffer, id));
#ifdef DDS_HAS_TYPE_DISCOVERY
      dynamic::endpoint(out, info);
#endif
    }
  }
#endif
}

dds_entity_t builtinTopic(const std::string &name) {
  if (name == "DCPSParticipant") return DDS_BUILTIN_TOPIC_DCPSPARTICIPANT;
  if (name == "DCPSTopic") return DDS_BUILTIN_TOPIC_DCPSTOPIC;
  if (name == "DCPSPublication") return DDS_BUILTIN_TOPIC_DCPSPUBLICATION;
  if (name == "DCPSSubscription") return DDS_BUILTIN_TOPIC_DCPSSUBSCRIPTION;
  throw std::invalid_argument("Unknown built-in topic");
}

Napi::Object discoveryData(Napi::Env env, dds_entity_t topic, const void *ptr) {
  auto out = Napi::Object::New(env);
  if (topic == DDS_BUILTIN_TOPIC_DCPSPARTICIPANT) {
    const auto &p = *static_cast<const dds_builtintopic_participant_t *>(ptr);
    out.Set("key", identifier(p.key.v));
    out.Set("qos", discoveredQos(env, p.qos));
  } else if (topic == DDS_BUILTIN_TOPIC_DCPSTOPIC) {
    const auto &t = *static_cast<const dds_builtintopic_topic_t *>(ptr);
    out.Set("key", identifier(t.key.d));
    out.Set("topicName", t.topic_name);
    out.Set("typeName", t.type_name);
    out.Set("qos", discoveredQos(env, t.qos));
  } else {
    endpointIdentity(out, *static_cast<const dds_builtintopic_endpoint_t *>(ptr));
  }
  return out;
}
