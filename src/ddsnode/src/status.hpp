#pragma once

// DDS getters consume only the requested status's changes.
Napi::Object statusDetail(Napi::Env env, dds_entity_t handle, const std::string &name) {
  auto out = Napi::Object::New(env);
  auto totals = [&](const auto &s) {
    out.Set("totalCount", s.total_count);
    out.Set("totalCountChange", s.total_count_change);
  };
  auto matched = [&](const auto &s) {
    totals(s);
    out.Set("currentCount", s.current_count);
    out.Set("currentCountChange", s.current_count_change);
  };
  auto instance = [&](dds_instance_handle_t h) { return Napi::BigInt::New(env, static_cast<uint64_t>(h)); };
  if (name == "publicationMatched") {
    dds_publication_matched_status_t s{};
    check(dds_get_publication_matched_status(handle, &s));
    matched(s);
    out.Set("lastSubscriptionHandle", instance(s.last_subscription_handle));
  } else if (name == "subscriptionMatched") {
    dds_subscription_matched_status_t s{};
    check(dds_get_subscription_matched_status(handle, &s));
    matched(s);
    out.Set("lastPublicationHandle", instance(s.last_publication_handle));
  } else if (name == "livelinessChanged") {
    dds_liveliness_changed_status_t s{};
    check(dds_get_liveliness_changed_status(handle, &s));
    out.Set("aliveCount", s.alive_count);
    out.Set("aliveCountChange", s.alive_count_change);
    out.Set("notAliveCount", s.not_alive_count);
    out.Set("notAliveCountChange", s.not_alive_count_change);
    out.Set("lastPublicationHandle", instance(s.last_publication_handle));
  } else if (name == "sampleRejected") {
    dds_sample_rejected_status_t s{};
    check(dds_get_sample_rejected_status(handle, &s));
    totals(s);
    const char *reasons[] = {"none", "instances-limit", "samples-limit", "samples-per-instance-limit"};
    out.Set("lastReason", reasons[s.last_reason]);
    out.Set("lastInstanceHandle", instance(s.last_instance_handle));
  } else if (name == "sampleLost") {
    dds_sample_lost_status_t s{};
    check(dds_get_sample_lost_status(handle, &s));
    totals(s);
  } else if (name == "livelinessLost") {
    dds_liveliness_lost_status_t s{};
    check(dds_get_liveliness_lost_status(handle, &s));
    totals(s);
  } else if (name == "offeredDeadlineMissed") {
    dds_offered_deadline_missed_status_t s{};
    check(dds_get_offered_deadline_missed_status(handle, &s));
    totals(s);
    out.Set("lastInstanceHandle", instance(s.last_instance_handle));
  } else if (name == "requestedDeadlineMissed") {
    dds_requested_deadline_missed_status_t s{};
    check(dds_get_requested_deadline_missed_status(handle, &s));
    totals(s);
    out.Set("lastInstanceHandle", instance(s.last_instance_handle));
  } else if (name == "inconsistentTopic") {
    dds_inconsistent_topic_status_t s{};
    check(dds_get_inconsistent_topic_status(handle, &s));
    totals(s);
  } else throw std::invalid_argument("Unknown status");
  return out;
}
