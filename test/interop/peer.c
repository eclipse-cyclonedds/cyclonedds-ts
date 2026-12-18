/* An independent oracle: only this test peer uses Cyclone's generated C mapping. */
#include <dds/dds.h>
#include "HelloWorld.h"
#include <stdio.h>
#include <string.h>
int main(void) {
  dds_entity_t p = dds_create_participant(0, NULL, NULL);
  if (p < 0) return 1;
  dds_entity_t out = dds_create_topic(p, &HelloWorld_Msg_desc, "DDSTS_Interop_Out", NULL, NULL);
  dds_entity_t back = dds_create_topic(p, &HelloWorld_Msg_desc, "DDSTS_Interop_Back", NULL, NULL);
  dds_qos_t *qos = dds_create_qos();
  dds_qset_reliability(qos, DDS_RELIABILITY_RELIABLE, DDS_MSECS(100));
  dds_data_representation_id_t rep = DDS_DATA_REPRESENTATION_XCDR1;
  dds_qset_data_representation(qos, 1, &rep);
  dds_qset_partition1(qos, "ts-interop");
  dds_qset_type_consistency(qos, DDS_TYPE_CONSISTENCY_DISALLOW_TYPE_COERCION, false, false, false, true, true);
  dds_entity_t reader = dds_create_reader(p, out, qos, NULL);
  dds_entity_t writer = dds_create_writer(p, back, qos, NULL);
  dds_delete_qos(qos);
  if (out < 0 || back < 0 || reader < 0 || writer < 0) { dds_delete(p); return 2; }
  int result = 3;
  for (int i = 0; i < 180; i++) {
    // Discovery is asynchronous in both directions. Never publish a volatile
    // reply until the C writer knows about the TypeScript reader.
    if (dds_get_matched_subscriptions(writer, NULL, 0) <= 0) {
      dds_sleepfor(DDS_MSECS(50));
      continue;
    }
    void *sample = NULL; dds_sample_info_t info;
    dds_return_t n = dds_take(reader, &sample, &info, 1, 1);
    if (n < 0) break;
    if (n == 1) {
      HelloWorld_Msg *m = sample;
      if (info.valid_data && m->userID == 42 && strcmp(m->message, "TypeScript to C") == 0 &&
          m->payload._length == 3 && m->payload._buffer[0] == 1 && m->payload._buffer[1] == 128 && m->payload._buffer[2] == 255) {
        strcpy(m->message, "C to TypeScript");
        if (dds_write(writer, m) == DDS_RETCODE_OK) { result = dds_wait_for_acks(writer, DDS_SECS(2)) == DDS_RETCODE_OK ? 0 : 4; }
      }
      dds_return_loan(reader, &sample, n);
      if (result == 0) break;
    }
    dds_sleepfor(DDS_MSECS(100));
  }
  if (result) fprintf(stderr, "C peer failed: %d\n", result);
  dds_delete(p); return result;
}
