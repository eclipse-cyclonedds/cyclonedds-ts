#pragma once
#include <napi.h>
#include <dds/dds.h>
#include <memory>
#include <stdexcept>

// DDS invokes callbacks on its own threads and sometimes inside write(). A
// single queued wakeup is sufficient: the status bits and samples live in DDS.
// No callback waits for JavaScript, takes a loan or touches the runtime map.
class Notifications {
  napi_env env;
  dds_entity_t endpoint;
  napi_threadsafe_function queue = nullptr;
  bool registered = false;

  static void wake(void *arg) noexcept {
    auto &self = *static_cast<Notifications *>(arg);
    // Cyclone serializes callbacks per endpoint. Detaching waits for all
    // callbacks to finish before we release the queue.
    if (self.queue && napi_call_threadsafe_function(self.queue, nullptr, napi_tsfn_nonblocking) == napi_closing)
      self.queue = nullptr;
  }
  static void cleanup(void *arg) noexcept {
    auto &self = *static_cast<Notifications *>(arg);
    self.registered = false;
    dds_set_listener(self.endpoint, nullptr);
    self.release();
  }
  void release() noexcept {
    if (queue) napi_release_threadsafe_function(queue, napi_tsfn_release);
    queue = nullptr;
  }
public:
  Notifications(Napi::Env env, dds_entity_t endpoint, Napi::Function callback)
    : env(env), endpoint(endpoint) {
    auto resource = Napi::String::New(env, "Cyclone DDS notification");
    if (napi_create_threadsafe_function(env, callback, nullptr, resource, 1, 1,
          nullptr, nullptr, nullptr, nullptr, &queue) != napi_ok)
      throw std::runtime_error("Cannot create DDS notification queue");
    // Run before Node tears down the thread-safe function on worker exit.
    if (napi_add_env_cleanup_hook(env, cleanup, this) != napi_ok) {
      release();
      throw std::runtime_error("Cannot register DDS notification cleanup");
    }
    registered = true;
  }
  ~Notifications() {
    if (registered) napi_remove_env_cleanup_hook(env, cleanup, this);
    release();
  }
  Notifications(const Notifications &) = delete;
  dds_return_t install(uint32_t mask) {
    std::unique_ptr<dds_listener_t, decltype(&dds_delete_listener)> listener(dds_create_listener(nullptr), dds_delete_listener);
    if (!listener) throw std::bad_alloc();
    // Keep status bits set until JavaScript acknowledges them.
    if (mask & DDS_DATA_ON_READERS_STATUS)
      dds_lset_data_on_readers_arg(listener.get(), [](dds_entity_t, void *arg) { wake(arg); }, this, false);
    if (mask & DDS_DATA_AVAILABLE_STATUS)
      dds_lset_data_available_arg(listener.get(), [](dds_entity_t, void *arg) { wake(arg); }, this, false);
#define DDSTS_LISTEN(NAME, name) \
    if (mask & DDS_##NAME##_STATUS) \
      dds_lset_##name##_arg(listener.get(), [](dds_entity_t, dds_##name##_status_t, void *arg) { wake(arg); }, this, false)
    DDSTS_LISTEN(INCONSISTENT_TOPIC, inconsistent_topic);
    DDSTS_LISTEN(PUBLICATION_MATCHED, publication_matched);
    DDSTS_LISTEN(SUBSCRIPTION_MATCHED, subscription_matched);
    DDSTS_LISTEN(LIVELINESS_LOST, liveliness_lost);
    DDSTS_LISTEN(LIVELINESS_CHANGED, liveliness_changed);
    DDSTS_LISTEN(OFFERED_INCOMPATIBLE_QOS, offered_incompatible_qos);
    DDSTS_LISTEN(REQUESTED_INCOMPATIBLE_QOS, requested_incompatible_qos);
    DDSTS_LISTEN(OFFERED_DEADLINE_MISSED, offered_deadline_missed);
    DDSTS_LISTEN(REQUESTED_DEADLINE_MISSED, requested_deadline_missed);
    DDSTS_LISTEN(SAMPLE_LOST, sample_lost);
    DDSTS_LISTEN(SAMPLE_REJECTED, sample_rejected);
#undef DDSTS_LISTEN
    return dds_set_listener(endpoint, listener.get());
  }
};
