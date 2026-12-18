#include <napi.h>
#include <dds/dds.h>
#include "sertype.h"
#include <cmath>
#include <map>
#include <memory>
#include <stdexcept>
#include <vector>
#include "keyed.hpp"
#include "notifications.hpp"
#ifdef DDS_HAS_TYPELIB
#include <dds/ddsi/ddsi_typelib.h>
#endif

namespace {
enum class Kind { Participant, Publisher, Subscriber, Topic, Writer, Reader, ReadCondition, Guard, WaitSet };
struct Entity {
  dds_entity_t handle;
  Kind kind;
  uint32_t parent;
  dds_entity_t participant;
  const ddsi_sertype *type;
  uint32_t representation = 0;
  bool keyed = false;
  uint32_t allowed = 0;
  dds_entity_t builtin = 0;
  dds_entity_t group = 0;
  // Derived XCDR2 reader types can use a different instance map from the
  // topic type used by dds_lookup_instance. Only index handles, never loans.
  std::multimap<uint32_t, dds_instance_handle_t> observed{};
  std::map<dds_instance_handle_t, bool> handles{}; // true for explicit registration
};
void check(dds_return_t code) {
  if (code < 0) throw std::runtime_error(std::string("Cyclone DDS: ") + dds_strretcode(code));
}
uint32_t integer(const Napi::Value &v, uint32_t min, uint32_t max) {
  if (!v.IsNumber()) throw std::invalid_argument("Expected integer");
  const double n = v.As<Napi::Number>().DoubleValue();
  if (!std::isfinite(n) || std::floor(n) != n || n < min || n > max) throw std::invalid_argument("Integer out of range");
  return static_cast<uint32_t>(n);
}
std::string text(const Napi::Value &v) {
  if (!v.IsString()) throw std::invalid_argument("Expected string");
  auto s = v.As<Napi::String>().Utf8Value();
  if (s.empty() || s.find('\0') != std::string::npos) throw std::invalid_argument("Invalid string");
  return s;
}
dds_duration_t durationMs(Napi::Value value, dds_duration_t fallback = DDS_INFINITY) {
  if (value.IsUndefined()) return fallback;
  const double n = value.As<Napi::Number>().DoubleValue();
  if (!std::isfinite(n) || std::floor(n) != n || n < 0 || n > DDS_INFINITY / DDS_NSECS_IN_MSEC)
    throw std::invalid_argument("Invalid DDS duration");
  return DDS_MSECS(static_cast<dds_duration_t>(n));
}

#include "discovery.hpp"
#include "status.hpp"

auto makeQos(Napi::Object options) {
  std::unique_ptr<dds_qos_t, decltype(&dds_delete_qos)> qos(dds_create_qos(), dds_delete_qos);
  if (!qos) throw std::bad_alloc();
  if (auto v = options.Get("entityName"); !v.IsUndefined()) dds_qset_entity_name(qos.get(), text(v).c_str());
  auto bytes = [&](const char *key, auto setter) {
    auto v = options.Get(key);
    if (v.IsUndefined()) return;
    auto data = v.As<Napi::Uint8Array>();
    setter(qos.get(), data.Data(), data.ByteLength());
  };
  bytes("userData", dds_qset_userdata);
  bytes("groupData", dds_qset_groupdata);
  bytes("topicData", dds_qset_topicdata);
  if (auto v = options.Get("partitions"); !v.IsUndefined()) {
    auto array = v.As<Napi::Array>();
    std::vector<std::string> names;
    std::vector<const char *> pointers;
    for (uint32_t i = 0; i < array.Length(); ++i) names.push_back(array.Get(i).As<Napi::String>().Utf8Value());
    for (const auto &name : names) pointers.push_back(name.c_str());
    dds_qset_partition(qos.get(), static_cast<uint32_t>(names.size()), pointers.data());
  }
  if (auto v = options.Get("presentation"); !v.IsUndefined()) {
    auto policy = v.As<Napi::Object>();
    auto scope = text(policy.Get("accessScope"));
    dds_qset_presentation(qos.get(), scope == "group" ? DDS_PRESENTATION_GROUP :
      scope == "topic" ? DDS_PRESENTATION_TOPIC : DDS_PRESENTATION_INSTANCE,
      policy.Get("coherentAccess").ToBoolean().Value(), policy.Get("orderedAccess").ToBoolean().Value());
  }
  return qos;
}

void configureQos(dds_qos_t *qos, Napi::Object options, bool writer) {
  auto reliability = options.Get("reliability");
  if (!reliability.IsUndefined()) {
    const auto r = text(reliability);
    dds_qset_reliability(qos, r == "reliable" ? DDS_RELIABILITY_RELIABLE : DDS_RELIABILITY_BEST_EFFORT,
      durationMs(options.Get("maxBlockingTimeMs"), DDS_MSECS(100)));
  }
  auto durability = options.Get("durability");
  if (!durability.IsUndefined())
    dds_qset_durability(qos, text(durability) == "transient-local" ? DDS_DURABILITY_TRANSIENT_LOCAL : DDS_DURABILITY_VOLATILE);

  auto history = options.Get("history"), depth = options.Get("historyDepth");
  if (!history.IsUndefined() && text(history) == "keep-all") dds_qset_history(qos, DDS_HISTORY_KEEP_ALL, 1);
  else if (!depth.IsUndefined() || !history.IsUndefined())
    dds_qset_history(qos, DDS_HISTORY_KEEP_LAST, depth.IsUndefined() ? 1 : static_cast<int32_t>(integer(depth, 1, INT32_MAX)));
  if (auto v = options.Get("resourceLimits"); !v.IsUndefined()) {
    auto limit = [&](const char *name) -> int32_t {
      auto n = v.As<Napi::Object>().Get(name);
      return n.IsUndefined() ? DDS_LENGTH_UNLIMITED : static_cast<int32_t>(integer(n, 1, INT32_MAX));
    };
    dds_qset_resource_limits(qos, limit("maxSamples"), limit("maxInstances"), limit("maxSamplesPerInstance"));
  }
  if (auto v = options.Get("deadlineMs"); !v.IsUndefined()) dds_qset_deadline(qos, durationMs(v));
  if (auto v = options.Get("latencyBudgetMs"); !v.IsUndefined()) dds_qset_latency_budget(qos, durationMs(v));
  if (auto v = options.Get("ownership"); !v.IsUndefined())
    dds_qset_ownership(qos, text(v) == "exclusive" ? DDS_OWNERSHIP_EXCLUSIVE : DDS_OWNERSHIP_SHARED);
  if (auto v = options.Get("destinationOrder"); !v.IsUndefined())
    dds_qset_destination_order(qos, text(v) == "source-timestamp" ?
      DDS_DESTINATIONORDER_BY_SOURCE_TIMESTAMP : DDS_DESTINATIONORDER_BY_RECEPTION_TIMESTAMP);
  auto liveliness = options.Get("liveliness"), lease = options.Get("livelinessLeaseDurationMs");
  if (!liveliness.IsUndefined() || !lease.IsUndefined()) {
    const auto kind = liveliness.IsUndefined() ? "automatic" : text(liveliness);
    dds_qset_liveliness(qos, kind == "manual-by-topic" ? DDS_LIVELINESS_MANUAL_BY_TOPIC :
      kind == "manual-by-participant" ? DDS_LIVELINESS_MANUAL_BY_PARTICIPANT : DDS_LIVELINESS_AUTOMATIC, durationMs(lease));
  }
  if (writer) {
    if (auto v = options.Get("autodisposeUnregisteredInstances"); !v.IsUndefined())
      dds_qset_writer_data_lifecycle(qos, v.As<Napi::Boolean>().Value());
    if (auto v = options.Get("ownershipStrength"); !v.IsUndefined()) dds_qset_ownership_strength(qos, v.As<Napi::Number>().Int32Value());
    if (auto v = options.Get("transportPriority"); !v.IsUndefined()) dds_qset_transport_priority(qos, v.As<Napi::Number>().Int32Value());
    if (auto v = options.Get("lifespanMs"); !v.IsUndefined()) dds_qset_lifespan(qos, durationMs(v));
  } else {
    auto noWriter = options.Get("autopurgeNoWriterSamplesDelayMs");
    auto disposed = options.Get("autopurgeDisposedSamplesDelayMs");
    if (!noWriter.IsUndefined() || !disposed.IsUndefined())
      dds_qset_reader_data_lifecycle(qos, durationMs(noWriter), durationMs(disposed));
    if (auto v = options.Get("timeBasedFilterMs"); !v.IsUndefined()) dds_qset_time_based_filter(qos, durationMs(v));
    if (auto v = options.Get("typeConsistency"); !v.IsUndefined()) {
      auto policy = v.As<Napi::Object>();
      auto flag = [&](const char *name, bool fallback = false) {
        auto option = policy.Get(name);
        return option.IsUndefined() ? fallback : option.As<Napi::Boolean>().Value();
      };
      auto kind = policy.Get("kind");
      const bool exact = !kind.IsUndefined() && text(kind) == "disallow-coercion";
      // Exact matching compares Minimal TypeIdentifiers directly. Do not also
      // request widening checks on the sample: Cyclone 11.1 would require
      // non-key fields in key-only mutable dispose/unregister messages.
      dds_qset_type_consistency(qos, exact ? DDS_TYPE_CONSISTENCY_DISALLOW_TYPE_COERCION : DDS_TYPE_CONSISTENCY_ALLOW_TYPE_COERCION,
        flag("ignoreSequenceBounds", !exact), flag("ignoreStringBounds", !exact), flag("ignoreMemberNames"),
        flag("preventTypeWidening"), flag("forceTypeValidation"));
    }
  }
}

class Runtime : public Napi::ObjectWrap<Runtime> {
  std::map<uint32_t, Entity> entities;
  std::map<uint32_t, std::unique_ptr<Notifications>> notifications;
  uint32_t next = 1;
  Entity &get(const Napi::Value &v, Kind kind) {
    auto it = entities.find(integer(v, 1, UINT32_MAX));
    if (it == entities.end() || it->second.kind != kind) throw std::invalid_argument("Invalid or closed DDS entity");
    return it->second;
  }
  Napi::Value add(Napi::Env env, Entity entity) {
    check(entity.handle);
    if (next == 0) { dds_delete(entity.handle); throw std::runtime_error("Entity handles exhausted"); }
    auto id = next++;
    try { entities.emplace(id, std::move(entity)); } catch (...) { dds_delete(entity.handle); throw; }
    return Napi::Number::New(env, id);
  }
  void close(uint32_t id) {
    auto it = entities.find(id); if (it == entities.end()) return;
    std::vector<uint32_t> children;
    for (const auto &entry : entities) if (entry.second.parent == id) children.push_back(entry.first);
    for (auto child : children) close(child);
    check(dds_delete(it->second.handle));
    notifications.erase(id);
    entities.erase(it);
  }
  template<typename F> Napi::Value guard(const Napi::CallbackInfo &info, F f) {
    try { return f(); }
    catch (const Napi::Error &e) { e.ThrowAsJavaScriptException(); }
    catch (const std::exception &e) { Napi::Error::New(info.Env(), e.what()).ThrowAsJavaScriptException(); }
    return info.Env().Undefined();
  }
  Napi::Value participant(const Napi::CallbackInfo &info) {
    return guard(info, [&] {
      auto qos = makeQos(info[1].As<Napi::Object>());
      auto h = dds_create_participant(integer(info[0], 0, 232), qos.get(), nullptr);
      return add(info.Env(), {h, Kind::Participant, 0, h, nullptr});
    });
  }
  Napi::Value group(const Napi::CallbackInfo &info) {
    return guard(info, [&] {
      const auto &p = get(info[0], Kind::Participant);
      const bool publisher = info[1].As<Napi::Boolean>().Value();
      auto qos = makeQos(info[2].As<Napi::Object>());
      auto h = publisher ? dds_create_publisher(p.handle, qos.get(), nullptr)
                         : dds_create_subscriber(p.handle, qos.get(), nullptr);
      return add(info.Env(), {h, publisher ? Kind::Publisher : Kind::Subscriber,
        integer(info[0], 1, UINT32_MAX), p.handle, nullptr});
    });
  }
  Napi::Value builtin(const Napi::CallbackInfo &info) {
    return guard(info, [&] {
      const auto &p = get(info[0], Kind::Participant);
      auto topic = builtinTopic(text(info[1]));
      auto h = dds_create_reader(p.handle, topic, nullptr, nullptr);
      return add(info.Env(), {h, Kind::Reader, integer(info[0], 1, UINT32_MAX), p.handle, nullptr, 0, false, 0, topic});
    });
  }
  Napi::Value guid(const Napi::CallbackInfo &info) {
    return guard(info, [&] {
      dds_guid_t id{};
      check(dds_get_guid(entities.at(integer(info[0], 1, UINT32_MAX)).handle, &id));
      return Napi::String::New(info.Env(), identifier(id.v));
    });
  }
  Napi::Value detail(const Napi::CallbackInfo &info) {
    return guard(info, [&] {
      return statusDetail(info.Env(), entities.at(integer(info[0], 1, UINT32_MAX)).handle, text(info[1]));
    });
  }
  Napi::Value topic(const Napi::CallbackInfo &info) {
    return guard(info, [&] {
      auto p = get(info[0], Kind::Participant); auto typeName = text(info[1]); auto name = text(info[2]); auto fp = text(info[3]);
      auto qos = makeQos(info[9].As<Napi::Object>());
      ddsts_metadata meta{};
      if (!info[7].IsUndefined() || !info[8].IsUndefined()) {
        auto blob = [](Napi::Value value) -> dds_type_meta_ser {
          if (!value.IsBuffer()) throw std::invalid_argument("Expected XTypes metadata buffers");
          auto bytes = value.As<Napi::Buffer<uint8_t>>();
          if (!bytes.Length() || bytes.Length() > 16u * 1024u * 1024u) throw std::invalid_argument("Invalid XTypes metadata size");
          return {bytes.Data(), static_cast<uint32_t>(bytes.Length())};
        };
        meta = {blob(info[7]), blob(info[8])};
        if (!ddsts_metadata_valid(typeName.c_str(), &meta))
          throw std::invalid_argument("Invalid or mismatched XTypes metadata, or Cyclone DDS lacks type library support");
      }
      if (info[6].IsObject()) {
        auto allowed = integer(info[4], 1, 5);
        auto h = keyed::topic(p.handle, name, typeName, info[6].As<Napi::Object>(), meta, qos.get());
        check(h);
        const ddsi_sertype *type = nullptr;
        auto rc = dds_get_entity_sertype(h, &type);
        if (rc < 0) { dds_delete(h); check(rc); }
        return add(info.Env(), {h, Kind::Topic, integer(info[0], 1, UINT32_MAX), p.handle, type, 0, true, allowed});
      }
      auto *type = ddsts_type_new(typeName.c_str(), fp.c_str(), integer(info[4], 1, 5), integer(info[5], 0, 2), &meta);
      if (!type) throw std::invalid_argument("Invalid type fingerprint or allocation failure");
      auto h = dds_create_topic_sertype(p.handle, name.c_str(), &type, qos.get(), nullptr, nullptr);
      if (h < 0) { ddsi_sertype_unref(type); check(h); }
      return add(info.Env(), {h, Kind::Topic, integer(info[0], 1, UINT32_MAX), p.handle, type, 0, false, type->allowed_data_representation});
    });
  }
  Napi::Value endpoint(const Napi::CallbackInfo &info, bool writer) {
    return guard(info, [&] {
      auto t = get(info[0], Kind::Topic);
      if (!info[1].IsObject()) throw std::invalid_argument("Expected QoS object");
      auto options = info[1].As<Napi::Object>();
      auto owner = t.participant;
      if (!info[2].IsUndefined()) {
        const auto &group = get(info[2], writer ? Kind::Publisher : Kind::Subscriber);
        if (group.participant != t.participant) throw std::invalid_argument("Group and topic must share a participant");
        owner = group.handle;
      }
      auto qos = makeQos(options);
      configureQos(qos.get(), options, writer);
      uint32_t selected = (t.allowed & DDS_DATA_REPRESENTATION_FLAG_XCDR1) ? 1u : 2u;
      auto representationOption = options.Get("dataRepresentation");
      if (!representationOption.IsUndefined()) {
        const auto name = text(representationOption);
        if (name != "xcdr1" && name != "xcdr2") throw std::invalid_argument("Invalid data representation");
        selected = name == "xcdr1" ? 1u : 2u;
        if (!(t.allowed & (selected == 1 ? DDS_DATA_REPRESENTATION_FLAG_XCDR1 : DDS_DATA_REPRESENTATION_FLAG_XCDR2))) throw std::invalid_argument("Data representation is unsupported by this type");
      }
      dds_data_representation_id_t representations[2]; uint32_t count = 0;
      if (!writer && representationOption.IsUndefined()) {
        if (t.allowed & 1u) representations[count++] = DDS_DATA_REPRESENTATION_XCDR1;
        if (t.allowed & DDS_DATA_REPRESENTATION_FLAG_XCDR2) representations[count++] = DDS_DATA_REPRESENTATION_XCDR2;
      } else representations[count++] = selected == 1 ? DDS_DATA_REPRESENTATION_XCDR1 : DDS_DATA_REPRESENTATION_XCDR2;
      dds_qset_data_representation(qos.get(), count, representations);
      auto h = writer ? dds_create_writer(owner, t.handle, qos.get(), nullptr)
                      : dds_create_reader(owner, t.handle, qos.get(), nullptr);
      check(h);
      const ddsi_sertype *endpointType = nullptr;
      auto rc = dds_get_entity_sertype(h, &endpointType);
      if (rc < 0) { dds_delete(h); check(rc); }
      return add(info.Env(), {h, writer ? Kind::Writer : Kind::Reader, integer(info[0], 1, UINT32_MAX), t.participant, endpointType, selected, t.keyed,
        !writer && representationOption.IsUndefined() ? t.allowed : (selected == 1 ? 1u : 4u), 0, owner});
    });
  }
  Napi::Value writer(const Napi::CallbackInfo &i) { return endpoint(i, true); }
  Napi::Value reader(const Napi::CallbackInfo &i) { return endpoint(i, false); }
  Napi::Value write(const Napi::CallbackInfo &info) {
    return guard(info, [&]() -> Napi::Value {
      const auto &w = get(info[0], Kind::Writer);
      if (!info[1].IsBuffer()) throw std::invalid_argument("Expected CDR Buffer");
      auto bytes = info[1].As<Napi::Buffer<uint8_t>>();
      if (bytes.Length() < 4 || ((bytes.Data()[1] < 2 ? 1u : 2u) != w.representation))
        throw std::invalid_argument("CDR encoding does not match writer QoS");
      auto *sample = serialized(w, bytes);
      if (!sample) throw std::invalid_argument("Invalid or oversized CDR sample");
      // Keep one reference locally: writecdr consumes its own reference on the valid writer path.
      ddsi_serdata_ref(sample);
      const auto rc = dds_writecdr(w.handle, sample);
      ddsi_serdata_unref(sample);
      check(rc); return info.Env().Undefined();
    });
  }
  static ddsi_serdata *serialized(const Entity &entity, Napi::Buffer<uint8_t> bytes) {
    if (bytes.Length() < 4 || bytes.Length() > 16u * 1024u * 1024u) return nullptr;
    return ddsts_data_new(entity.type, bytes.Data(), bytes.Length());
  }
  Napi::Value instance(const Napi::CallbackInfo &info) {
    return guard(info, [&]() -> Napi::Value {
      const auto op = text(info[1]);
      const auto id = integer(info[0], 1, UINT32_MAX);
      auto &e = entities.at(id);
      if (!e.keyed || (e.kind != Kind::Writer && !(op == "lookup" && e.kind == Kind::Reader)))
        throw std::invalid_argument("Expected a keyed DDS endpoint");
      dds_instance_handle_t handle = DDS_HANDLE_NIL;
      if (info[2].IsBigInt()) {
        bool lossless = false;
        handle = info[2].As<Napi::BigInt>().Uint64Value(&lossless);
        // DDS handles are domain-wide. A foreign key must never be decoded as this type.
        if (!lossless || !e.handles.count(handle)) throw std::invalid_argument("Unknown instance handle for this writer");
        if (op == "dispose") check(dds_dispose_ih(e.handle, handle));
        else if (op == "unregister") check(dds_unregister_instance_ih(e.handle, handle));
        else throw std::invalid_argument("Expected key fields");
      } else {
        if (!info[2].IsBuffer()) throw std::invalid_argument("Expected a serialized key");
        std::unique_ptr<ddsi_serdata, decltype(&ddsi_serdata_unref)> data(
          serialized(e, info[2].As<Napi::Buffer<uint8_t>>()), ddsi_serdata_unref);
        if (!data) throw std::invalid_argument("Invalid CDR instance sample");
        auto release = [&](void *ptr) { ddsi_sertype_free_sample(e.type, ptr, DDS_FREE_ALL); };
        std::unique_ptr<void, decltype(release)> sample(ddsi_sertype_alloc_sample(e.type), release);
        if (!sample || !ddsi_serdata_to_sample(data.get(), sample.get(), nullptr, nullptr))
          throw std::invalid_argument("Cannot decode instance sample");
        handle = dds_lookup_instance(e.handle, sample.get());
        // A remote writer has no local endpoint on which to retry lookup.
        // Confirm both liveness and full key equality, including hash collisions.
        if (e.kind == Kind::Reader && !e.observed.empty()) {
          const auto range = e.observed.equal_range(data->hash);
          for (auto it = range.first; it != range.second;) {
            std::unique_ptr<void, decltype(release)> key(ddsi_sertype_alloc_sample(e.type), release);
            if (!key) throw std::bad_alloc();
            if (dds_instance_get_key(e.handle, it->second, key.get()) != DDS_RETCODE_OK) {
              it = e.observed.erase(it);
              continue;
            }
            decltype(data) candidate(ddsi_serdata_from_sample(e.type, SDK_KEY, key.get()), ddsi_serdata_unref);
            if (candidate && ddsi_serdata_eqkey(candidate.get(), data.get())) {
              handle = it->second;
              break;
            }
            ++it;
          }
        }
        // Cyclone 11.1 reader lookup uses the topic representation. Locally
        // delivered XCDR2 samples can instead use the writer's derived type.
        if (!handle && e.kind == Kind::Reader) {
          for (const auto &entry : entities) {
            const auto &w = entry.second;
            if (w.kind == Kind::Writer && w.parent == e.parent && (w.allowed & e.allowed) &&
                (handle = dds_lookup_instance(w.handle, sample.get())) != DDS_HANDLE_NIL) break;
          }
        }
        if (op == "register") {
          auto it = e.handles.find(handle);
          if (it == e.handles.end() || !it->second) check(dds_register_instance(e.handle, &handle, sample.get()));
        } else if (op == "dispose") check(dds_dispose(e.handle, sample.get()));
        else if (op == "unregister") check(dds_unregister_instance(e.handle, sample.get()));
        else if (op != "lookup") throw std::invalid_argument("Unknown instance operation");
      }
      if (op == "unregister") e.handles.erase(handle);
      if (handle && (op == "register" || op == "lookup")) {
        if (op == "register") e.handles[handle] = true;
        else if (e.kind == Kind::Writer) e.handles.emplace(handle, false);
        return Napi::BigInt::New(info.Env(), static_cast<uint64_t>(handle));
      }
      return info.Env().Undefined();
    });
  }
  Napi::Value condition(const Napi::CallbackInfo &info) {
    return guard(info, [&] {
      const auto parent = integer(info[0], 1, UINT32_MAX);
      const auto kind = text(info[1]);
      if (kind == "read") {
        const auto &r = get(info[0], Kind::Reader);
        return add(info.Env(), {dds_create_readcondition(r.handle, integer(info[2], 1, DDS_ANY_STATE)),
          Kind::ReadCondition, parent, r.participant, nullptr});
      }
      const auto &p = get(info[0], Kind::Participant);
      if (kind == "guard")
        return add(info.Env(), {dds_create_guardcondition(p.handle), Kind::Guard, parent, p.handle, nullptr});
      if (kind != "waitset") throw std::invalid_argument("Invalid condition");
      return add(info.Env(), {dds_create_waitset(p.handle), Kind::WaitSet, parent, p.handle, nullptr});
    });
  }
  Napi::Value trigger(const Napi::CallbackInfo &info) {
    return guard(info, [&] {
      const auto &e = entities.at(integer(info[0], 1, UINT32_MAX));
      if (!info[1].IsUndefined()) {
        if (e.kind != Kind::Guard) throw std::invalid_argument("Expected guard condition");
        check(dds_set_guardcondition(e.handle, info[1].As<Napi::Boolean>().Value()));
      }
      const auto active = dds_triggered(e.handle);
      check(active);
      return Napi::Boolean::New(info.Env(), active != 0);
    });
  }
  Napi::Value listen(const Napi::CallbackInfo &info) {
    return guard(info, [&]() -> Napi::Value {
      const auto id = integer(info[0], 1, UINT32_MAX);
      const auto &e = entities.at(id);
      if (e.kind != Kind::Reader && e.kind != Kind::Writer && e.kind != Kind::Subscriber && e.kind != Kind::Topic)
        throw std::invalid_argument("Entity does not support listeners");
      const auto mask = integer(info[1], 0, UINT32_MAX);
      if (!mask) {
        check(dds_set_listener(e.handle, nullptr));
        notifications.erase(id);
      } else {
        auto nextListener = std::make_unique<Notifications>(info.Env(), e.handle, info[2].As<Napi::Function>());
        auto &slot = notifications[id];
        check(nextListener->install(mask));
        slot = std::move(nextListener);
        if (e.kind == Kind::Subscriber) {
          // Cyclone only propagates changes to callbacks already inherited at
          // reader creation. Reapply existing listeners to inherit a new one.
          std::unique_ptr<dds_listener_t, decltype(&dds_delete_listener)> current(dds_create_listener(nullptr), dds_delete_listener);
          if (!current) throw std::bad_alloc();
          for (const auto &entry : entities) {
            const auto &child = entry.second;
            if (child.group != e.handle || child.kind != Kind::Reader) continue;
            check(dds_get_listener(child.handle, current.get()));
            check(dds_set_listener(child.handle, current.get()));
          }
        }
      }
      return info.Env().Undefined();
    });
  }
  Napi::Value status(const Napi::CallbackInfo &info) {
    return guard(info, [&] {
      const auto &e = entities.at(integer(info[0], 1, UINT32_MAX));
      const auto mask = integer(info[1], 0, UINT32_MAX);
      const auto op = text(info[2]);
      uint32_t bits = 0;
      if (op == "enable") check(dds_set_status_mask(e.handle, mask));
      else if (op == "take") check(dds_take_status(e.handle, &bits, mask));
      else check(dds_read_status(e.handle, &bits, mask));
      return Napi::Number::New(info.Env(), bits);
    });
  }
  Napi::Value attach(const Napi::CallbackInfo &info) {
    return guard(info, [&]() -> Napi::Value {
      const auto &ws = get(info[0], Kind::WaitSet);
      const auto id = integer(info[1], 1, UINT32_MAX);
      const auto &e = entities.at(id);
      if (ws.participant != e.participant) throw std::invalid_argument("Conditions must belong to the same participant");
      if (info[2].As<Napi::Boolean>().Value()) check(dds_waitset_attach(ws.handle, e.handle, id));
      else check(dds_waitset_detach(ws.handle, e.handle));
      return info.Env().Undefined();
    });
  }
  // The worker never touches the JS-owned entity map. Cyclone pins the handle
  // during the wait and wakes blocked waiters when the waitset is deleted.
  class WaitWorker : public Napi::AsyncWorker {
    Napi::Promise::Deferred deferred;
    dds_entity_t ws;
    dds_duration_t timeout;
  public:
    WaitWorker(Napi::Env env, dds_entity_t ws, uint32_t ms)
      : AsyncWorker(env), deferred(Napi::Promise::Deferred::New(env)), ws(ws), timeout(DDS_MSECS(ms)) {}
    Napi::Promise promise() { return deferred.Promise(); }
    void Execute() override {
      const auto rc = dds_waitset_wait(ws, nullptr, 0, timeout);
      if (rc < 0) SetError(dds_strretcode(rc));
    }
    void OnOK() override { deferred.Resolve(Env().Undefined()); }
    void OnError(const Napi::Error &error) override { deferred.Reject(error.Value()); }
  };
  Napi::Value wait(const Napi::CallbackInfo &info) {
    return guard(info, [&] {
      const auto &ws = get(info[0], Kind::WaitSet);
      auto worker = std::make_unique<WaitWorker>(info.Env(), ws.handle, integer(info[1], 1, 100));
      auto promise = worker->promise();
      worker->Queue();
      worker.release();
      return promise;
    });
  }
  static Napi::Object sampleWithInfo(Napi::Env env, const dds_sample_info_t &m, Napi::Value value) {
    auto sample = Napi::Object::New(env);
    auto details = Napi::Object::New(env);
    details.Set("sampleState", m.sample_state == DDS_READ_SAMPLE_STATE ? "read" : "not-read");
    details.Set("viewState", m.view_state == DDS_NEW_VIEW_STATE ? "new" : "not-new");
    details.Set("validData", m.valid_data);
    details.Set("instanceHandle", Napi::BigInt::New(env, static_cast<uint64_t>(m.instance_handle)));
    details.Set("instanceState", m.instance_state == DDS_ALIVE_INSTANCE_STATE ? "alive" :
      m.instance_state == DDS_NOT_ALIVE_DISPOSED_INSTANCE_STATE ? "disposed" : "no-writers");
    sample.Set("info", details);
    sample.Set("data", value);
    return sample;
  }
  Napi::Value discover(const Napi::CallbackInfo &info) {
    return guard(info, [&] {
      const auto &r = get(info[0], Kind::Reader);
      if (!r.builtin) throw std::invalid_argument("Expected a built-in reader");
      const auto max = integer(info[1], 1, 65536);
      const auto mask = integer(info[2], 1, DDS_ANY_STATE);
      std::vector<void *> data(max, nullptr);
      std::vector<dds_sample_info_t> meta(max);
      const auto count = (info[3].As<Napi::Boolean>().Value() ? dds_take_mask : dds_read_mask)(
        r.handle, data.data(), meta.data(), max, max, mask);
      check(count);
      struct Loan {
        dds_entity_t reader;
        void **data;
        int32_t count;
        ~Loan() { if (count) dds_return_loan(reader, data, count); }
      } loan{r.handle, data.data(), count};
      auto result = Napi::Array::New(info.Env(), count);
      for (int32_t i = 0; i < count; ++i) {
        Napi::Value value = info.Env().Undefined();
        if (meta[i].valid_data) value = discoveryData(info.Env(), r.builtin, data[i]);
        result.Set(static_cast<uint32_t>(i), sampleWithInfo(info.Env(), meta[i], value));
      }
      return result;
    });
  }
  Napi::Value receive(const Napi::CallbackInfo &info) {
    return guard(info, [&]() -> Napi::Value {
      auto &r = get(info[0], Kind::Reader);
      const auto max = integer(info[1], 1, 65536);
      const auto mask = integer(info[2], 1, DDS_ANY_STATE);
      const bool take = info[3].As<Napi::Boolean>().Value();
      const bool withInfo = info[4].As<Napi::Boolean>().Value();
      std::vector<ddsi_serdata *> data(max, nullptr); std::vector<dds_sample_info_t> meta(max);
      const auto count = (take ? dds_takecdr : dds_readcdr)(r.handle, data.data(), max, meta.data(), mask);
      check(count);
      struct Loans {
        std::vector<ddsi_serdata *> &data; int32_t count;
        ~Loans() { for (int32_t i = 0; i < count; ++i) if (data[i]) ddsi_serdata_unref(data[i]); }
      } loans{data, count};
      auto result = Napi::Array::New(info.Env()); uint32_t index = 0;
      for (int32_t i = 0; i < count; i++) {
        const auto &m = meta[i];
        if (r.keyed && r.representation == 2 && data[i]) {
          const auto hash = data[i]->hash;
          const auto range = r.observed.equal_range(hash);
          auto it = range.first;
          while (it != range.second && it->second != m.instance_handle) ++it;
          if (m.instance_state == DDS_ALIVE_INSTANCE_STATE) {
            if (it == range.second) r.observed.emplace(hash, m.instance_handle);
          } else if (it != range.second) r.observed.erase(it);
        }
        Napi::Value value = info.Env().Undefined();
        if (m.valid_data && data[i]) {
          auto size = ddsi_serdata_size(data[i]);
          auto bytes = Napi::Buffer<uint8_t>::New(info.Env(), size);
          ddsi_serdata_to_ser(data[i], 0, size, bytes.Data());
          value = bytes;
        } else if (!withInfo) continue;
        if (withInfo) {
          value = sampleWithInfo(info.Env(), m, value);
        }
        result.Set(index++, value);
      }
      return result;
    });
  }
  Napi::Value incompatibleQosStatus(const Napi::CallbackInfo &info) {
    return guard(info, [&] {
      const auto &e = entities.at(integer(info[0], 1, UINT32_MAX));
      auto result = Napi::Object::New(info.Env());
      auto populate = [&](const auto &status) {
        result.Set("totalCount", status.total_count);
        result.Set("totalCountChange", status.total_count_change);
        result.Set("lastPolicyId", status.last_policy_id);
        static const std::map<uint32_t, const char *> names = {
          {DDS_RELIABILITY_QOS_POLICY_ID, "reliability"}, {DDS_DURABILITY_QOS_POLICY_ID, "durability"},
          {DDS_PRESENTATION_QOS_POLICY_ID, "presentation"}, {DDS_DEADLINE_QOS_POLICY_ID, "deadline"},
          {DDS_LATENCYBUDGET_QOS_POLICY_ID, "latencyBudget"}, {DDS_LIVELINESS_QOS_POLICY_ID, "liveliness"},
          {DDS_OWNERSHIP_QOS_POLICY_ID, "ownership"}, {DDS_DESTINATIONORDER_QOS_POLICY_ID, "destinationOrder"},
          {DDS_TYPE_CONSISTENCY_ENFORCEMENT_QOS_POLICY_ID, "typeConsistency"},
          {DDS_DATA_REPRESENTATION_QOS_POLICY_ID, "dataRepresentation"}
        };
        auto it = names.find(status.last_policy_id);
        if (it != names.end()) result.Set("lastPolicy", it->second);
        else result.Set("lastPolicy", info.Env().Undefined());
      };
      if (e.kind == Kind::Writer) {
        dds_offered_incompatible_qos_status_t status{};
        check(dds_get_offered_incompatible_qos_status(e.handle, &status));
        populate(status);
      } else {
        dds_requested_incompatible_qos_status_t status{};
        check(dds_get_requested_incompatible_qos_status(e.handle, &status));
        populate(status);
      }
      return result;
    });
  }
  static size_t matches(const Entity &e, dds_instance_handle_t *handles = nullptr, size_t capacity = 0) {
    const auto count = e.kind == Kind::Writer ? dds_get_matched_subscriptions(e.handle, handles, capacity)
                                             : dds_get_matched_publications(e.handle, handles, capacity);
    check(count);
    return static_cast<size_t>(count);
  }
  Napi::Value matchedCount(const Napi::CallbackInfo &info) {
    return guard(info, [&] {
      const auto &e = entities.at(integer(info[0], 1, UINT32_MAX));
      return Napi::Number::New(info.Env(), static_cast<double>(matches(e)));
    });
  }
  Napi::Value matchedEndpoints(const Napi::CallbackInfo &info) {
    return guard(info, [&] {
      const auto &e = entities.at(integer(info[0], 1, UINT32_MAX));
      auto result = Napi::Array::New(info.Env());
      std::vector<dds_instance_handle_t> handles(matches(e));
      if (handles.empty()) return result;
      // Matching may change between the count, enumeration and data calls.
      const size_t count = matches(e, handles.data(), handles.size());
      if (count < handles.size()) handles.resize(count);
      uint32_t index = 0;
      for (auto handle : handles) {
        auto *raw = e.kind == Kind::Writer ? dds_get_matched_subscription_data(e.handle, handle)
                                           : dds_get_matched_publication_data(e.handle, handle);
        if (!raw) continue;
        std::unique_ptr<dds_builtintopic_endpoint_t, decltype(&dds_builtintopic_free_endpoint)> peer(raw, dds_builtintopic_free_endpoint);
        auto entry = Napi::Object::New(info.Env());
        entry.Set("handle", Napi::BigInt::New(info.Env(), static_cast<uint64_t>(handle)));
        endpointIdentity(entry, *peer);
#ifdef DDS_HAS_TYPELIB
        const dds_typeinfo_t *typeInfo = nullptr;
        check(dds_builtintopic_get_endpoint_type_info(peer.get(), &typeInfo));
        if (typeInfo) {
          ddsi_typeid_str buf;
          if (auto id = ddsi_typeinfo_minimal_typeid(typeInfo)) entry.Set("minimalTypeId", ddsi_make_typeid_str(&buf, id));
          if (auto id = ddsi_typeinfo_complete_typeid(typeInfo)) entry.Set("completeTypeId", ddsi_make_typeid_str(&buf, id));
        }
#endif
        result.Set(index++, entry);
      }
      return result;
    });
  }
  Napi::Value assertLiveliness(const Napi::CallbackInfo &info) {
    return guard(info, [&] {
      const auto &e = entities.at(integer(info[0], 1, UINT32_MAX));
      check(dds_assert_liveliness(e.handle));
      return info.Env().Undefined();
    });
  }
  Napi::Value dispose(const Napi::CallbackInfo &info) {
    return guard(info, [&]() -> Napi::Value { close(integer(info[0], 1, UINT32_MAX)); return info.Env().Undefined(); });
  }
public:
  explicit Runtime(const Napi::CallbackInfo &info) : Napi::ObjectWrap<Runtime>(info) {}
  ~Runtime() override {
    // The environment may be shutting down. Deleting participants recursively frees DDS resources.
    for (const auto &entry : entities) if (entry.second.kind == Kind::Participant) dds_delete(entry.second.handle);
  }
  static Napi::Object init(Napi::Env env, Napi::Object) {
    auto cls = DefineClass(env, "DDSRuntime", {
      InstanceMethod("createGroup", &Runtime::group), InstanceMethod("guid", &Runtime::guid),
      InstanceMethod("createBuiltinReader", &Runtime::builtin), InstanceMethod("discover", &Runtime::discover),
      InstanceMethod("detail", &Runtime::detail),
      InstanceMethod("createParticipant", &Runtime::participant), InstanceMethod("createTopic", &Runtime::topic),
      InstanceMethod("createWriter", &Runtime::writer), InstanceMethod("createReader", &Runtime::reader),
      InstanceMethod("incompatibleQosStatus", &Runtime::incompatibleQosStatus),
      InstanceMethod("matchedEndpoints", &Runtime::matchedEndpoints),
      InstanceMethod("matchedCount", &Runtime::matchedCount), InstanceMethod("assertLiveliness", &Runtime::assertLiveliness),
      InstanceMethod("instance", &Runtime::instance), InstanceMethod("receive", &Runtime::receive),
      InstanceMethod("condition", &Runtime::condition), InstanceMethod("trigger", &Runtime::trigger),
      InstanceMethod("attach", &Runtime::attach), InstanceMethod("wait", &Runtime::wait),
      InstanceMethod("status", &Runtime::status), InstanceMethod("listen", &Runtime::listen),
      InstanceMethod("write", &Runtime::write), InstanceMethod("close", &Runtime::dispose)
    });
    return cls.New({});
  }
};
}
static Napi::Object init(Napi::Env env, Napi::Object exports) { return Runtime::init(env, exports); }
NODE_API_MODULE(ddsts, init)
