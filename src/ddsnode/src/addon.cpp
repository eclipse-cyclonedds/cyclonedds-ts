#include <napi.h>
#include <dds/dds.h>
#include "sertype.h"
#include <cmath>
#include <map>
#include <memory>
#include <stdexcept>
#include <vector>

namespace {
enum class Kind { Participant, Topic, Writer, Reader };
struct Entity {
  dds_entity_t handle;
  Kind kind;
  uint32_t parent;
  dds_entity_t participant;
  const ddsi_sertype *type;
  uint32_t representation = 0;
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
class Runtime : public Napi::ObjectWrap<Runtime> {
  std::map<uint32_t, Entity> entities;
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
    try { entities.emplace(id, entity); } catch (...) { dds_delete(entity.handle); throw; }
    return Napi::Number::New(env, id);
  }
  void close(uint32_t id) {
    auto it = entities.find(id); if (it == entities.end()) return;
    std::vector<uint32_t> children;
    for (const auto &entry : entities) if (entry.second.parent == id) children.push_back(entry.first);
    for (auto child : children) close(child);
    check(dds_delete(it->second.handle)); entities.erase(it);
  }
  template<typename F> Napi::Value guard(const Napi::CallbackInfo &info, F f) {
    try { return f(); }
    catch (const Napi::Error &e) { e.ThrowAsJavaScriptException(); }
    catch (const std::exception &e) { Napi::Error::New(info.Env(), e.what()).ThrowAsJavaScriptException(); }
    return info.Env().Undefined();
  }
  Napi::Value participant(const Napi::CallbackInfo &info) {
    return guard(info, [&] { auto h = dds_create_participant(integer(info[0], 0, 232), nullptr, nullptr);
      return add(info.Env(), {h, Kind::Participant, 0, h, nullptr}); });
  }
  Napi::Value topic(const Napi::CallbackInfo &info) {
    return guard(info, [&] {
      auto p = get(info[0], Kind::Participant); auto typeName = text(info[1]); auto name = text(info[2]); auto fp = text(info[3]);
      auto *type = ddsts_type_new(typeName.c_str(), fp.c_str(), integer(info[4], 1, 5), integer(info[5], 0, 2));
      if (!type) throw std::invalid_argument("Invalid type fingerprint or allocation failure");
      auto h = dds_create_topic_sertype(p.handle, name.c_str(), &type, nullptr, nullptr, nullptr);
      if (h < 0) { ddsi_sertype_unref(type); check(h); }
      return add(info.Env(), {h, Kind::Topic, integer(info[0], 1, UINT32_MAX), p.handle, type});
    });
  }
  Napi::Value endpoint(const Napi::CallbackInfo &info, bool writer) {
    return guard(info, [&] {
      auto t = get(info[0], Kind::Topic);
      if (!info[1].IsObject()) throw std::invalid_argument("Expected QoS object");
      auto options = info[1].As<Napi::Object>();
      std::unique_ptr<dds_qos_t, decltype(&dds_delete_qos)> qos(dds_create_qos(), dds_delete_qos);
      auto reliability = options.Get("reliability");
      if (!reliability.IsUndefined()) {
        auto r = text(reliability);
        if (r != "reliable" && r != "best-effort") throw std::invalid_argument("Invalid reliability");
        dds_qset_reliability(qos.get(), r == "reliable" ? DDS_RELIABILITY_RELIABLE : DDS_RELIABILITY_BEST_EFFORT, DDS_MSECS(100));
      }
      auto durability = options.Get("durability");
      if (!durability.IsUndefined()) {
        auto d = text(durability);
        if (d != "transient-local" && d != "volatile") throw std::invalid_argument("Invalid durability");
        dds_qset_durability(qos.get(), d == "transient-local" ? DDS_DURABILITY_TRANSIENT_LOCAL : DDS_DURABILITY_VOLATILE);
      }
      auto depth = options.Get("historyDepth");
      if (!depth.IsUndefined()) dds_qset_history(qos.get(), DDS_HISTORY_KEEP_LAST, static_cast<int32_t>(integer(depth, 1, INT32_MAX)));
      uint32_t selected = (t.type->allowed_data_representation & DDS_DATA_REPRESENTATION_FLAG_XCDR1) ? 1u : 2u;
      auto representationOption = options.Get("dataRepresentation");
      if (!representationOption.IsUndefined()) {
        const auto name = text(representationOption);
        if (name != "xcdr1" && name != "xcdr2") throw std::invalid_argument("Invalid data representation");
        selected = name == "xcdr1" ? 1u : 2u;
        if (!(t.type->allowed_data_representation & (selected == 1 ? DDS_DATA_REPRESENTATION_FLAG_XCDR1 : DDS_DATA_REPRESENTATION_FLAG_XCDR2))) throw std::invalid_argument("Data representation is unsupported by this type");
      }
      dds_data_representation_id_t representations[2]; uint32_t count = 0;
      if (!writer && representationOption.IsUndefined()) {
        if (t.type->allowed_data_representation & 1u) representations[count++] = DDS_DATA_REPRESENTATION_XCDR1;
        if (t.type->allowed_data_representation & DDS_DATA_REPRESENTATION_FLAG_XCDR2) representations[count++] = DDS_DATA_REPRESENTATION_XCDR2;
      } else representations[count++] = selected == 1 ? DDS_DATA_REPRESENTATION_XCDR1 : DDS_DATA_REPRESENTATION_XCDR2;
      dds_qset_data_representation(qos.get(), count, representations);
      auto h = writer ? dds_create_writer(t.participant, t.handle, qos.get(), nullptr)
                      : dds_create_reader(t.participant, t.handle, qos.get(), nullptr);
      return add(info.Env(), {h, writer ? Kind::Writer : Kind::Reader, integer(info[0], 1, UINT32_MAX), t.participant, t.type, selected});
    });
  }
  Napi::Value writer(const Napi::CallbackInfo &i) { return endpoint(i, true); }
  Napi::Value reader(const Napi::CallbackInfo &i) { return endpoint(i, false); }
  Napi::Value write(const Napi::CallbackInfo &info) {
    return guard(info, [&]() -> Napi::Value {
      auto w = get(info[0], Kind::Writer);
      if (!info[1].IsBuffer()) throw std::invalid_argument("Expected CDR Buffer");
      auto bytes = info[1].As<Napi::Buffer<uint8_t>>();
      if (bytes.Length() < 4 || ((bytes.Data()[1] < 2 ? 1u : 2u) != w.representation))
        throw std::invalid_argument("CDR encoding does not match writer QoS");
      auto *sample = ddsts_data_new(w.type, bytes.Data(), bytes.Length());
      if (!sample) throw std::invalid_argument("Invalid or oversized CDR sample");
      // Keep one reference locally: writecdr consumes its own reference on the valid writer path.
      ddsi_serdata_ref(sample);
      const auto rc = dds_writecdr(w.handle, sample);
      ddsi_serdata_unref(sample);
      check(rc); return info.Env().Undefined();
    });
  }
  Napi::Value take(const Napi::CallbackInfo &info) {
    return guard(info, [&]() -> Napi::Value {
      auto r = get(info[0], Kind::Reader); auto max = integer(info[1], 1, 65536);
      std::vector<ddsi_serdata *> data(max, nullptr); std::vector<dds_sample_info_t> meta(max);
      const auto count = dds_takecdr(r.handle, data.data(), max, meta.data(), DDS_ANY_STATE); check(count);
      struct Loans {
        std::vector<ddsi_serdata *> &data; int32_t count;
        ~Loans() { for (int32_t i = 0; i < count; ++i) if (data[i]) ddsi_serdata_unref(data[i]); }
      } loans{data, count};
      auto result = Napi::Array::New(info.Env()); uint32_t index = 0;
      for (int32_t i = 0; i < count; i++) if (meta[i].valid_data && data[i]) {
        auto size = ddsi_serdata_size(data[i]); auto bytes = Napi::Buffer<uint8_t>::New(info.Env(), size);
        ddsi_serdata_to_ser(data[i], 0, size, bytes.Data()); result.Set(index++, bytes);
      }
      return result;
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
      InstanceMethod("createParticipant", &Runtime::participant), InstanceMethod("createTopic", &Runtime::topic),
      InstanceMethod("createWriter", &Runtime::writer), InstanceMethod("createReader", &Runtime::reader),
      InstanceMethod("write", &Runtime::write), InstanceMethod("take", &Runtime::take), InstanceMethod("close", &Runtime::dispose)
    });
    return cls.New({});
  }
};
}
static Napi::Object init(Napi::Env env, Napi::Object exports) { return Runtime::init(env, exports); }
NODE_API_MODULE(ddsts, init)
