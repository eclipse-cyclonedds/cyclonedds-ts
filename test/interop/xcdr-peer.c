/* Independent XCDR oracle using Cyclone's own C mapping and codec. */
#include <dds/dds.h>
#include "Xcdr.h"
#include "Legacy.h"
#include <wchar.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

static bool point_ok(const Xcdr_Point *p) {
  return p->tag == 7 && p->serial == INT64_C(0x0102030405060708) && p->amount == 1.25;
}
static bool app_ok(const Xcdr_App *a) {
  return a->id == 42 && strcmp(a->text, "TypeScript to C") == 0 && point_ok(&a->point) &&
    a->labels._length == 2 && strcmp(a->labels._buffer[0], "hi") == 0 && strcmp(a->labels._buffer[1], "ä") == 0 &&
    a->points._length == 2 && point_ok(&a->points._buffer[0]) && a->points._buffer[1].tag == 9 &&
    a->points._buffer[1].serial == -7 && a->points._buffer[1].amount == -2.5 &&
    strcmp(a->names[0], "A") == 0 && strcmp(a->names[1], "B") == 0 && a->added == 0;
}
static bool mut_ok(const Xcdr_Mut *m) {
  return m->id == 42 && strcmp(m->text, "TypeScript to C") == 0 && point_ok(&m->point) && m->serial == INT64_C(0x0102030405060708) &&
    m->values._length == 3 && m->values._buffer[0] == -1 && m->values._buffer[1] == 2 && m->values._buffer[2] == 3 &&
    m->wide._length == 2 && m->wide._buffer[0] == -1 && m->wide._buffer[1] == INT64_MAX &&
    m->raw._length == 3 && m->raw._buffer[0] == 0 && m->raw._buffer[1] == 128 && m->raw._buffer[2] == 255 &&
    m->small == -123 && m->required && m->future == 0 && app_ok(&m->app);
}
static bool check_and_update(const char *mode, void *sample) {
  if (strncmp(mode, "legacy", 6) == 0) {
    LegacyReading *p = sample;
    if (p->sensor != 3 || wcscmp(p->site, L"\u6771\u4eac") || p->count != 42) return false;
    p->count++;
    return true;
  }
  if (strncmp(mode, "text", 4) == 0) {
    Complete_Text *p = sample;
    if (p->letter != 0x03a9 || wcscmp(p->title, L"A\U0001f30d") || !p->body ||
        wcscmp(p->body, L"\u6771\u4eac") || !p->count || *p->count != 42) return false;
    (*p->count)++;
    return true;
  }
  if (strcmp(mode, "record1") == 0) {
    Complete_Record *p = sample;
    if (p->tag != 7 || p->serial != -123 || !p->note || wcscmp(*p->note, L"\u03a9")) return false;
    p->serial++;
    return true;
  }
  if (strcmp(mode, "parameters1") == 0) {
    Complete_Parameters *p = sample;
    if (p->tag != 7 || p->serial != -123 || !p->note || wcscmp(*p->note, L"\u03a9") || p->future) return false;
    p->serial++;
    p->future = 9;
    return true;
  }
  if (strncmp(mode, "derived", 7) == 0) {
    Advanced_Derived *p = sample;
    if (p->parent.id != 33 || p->flags != 513 || p->wide != (UINT64_C(1) << 63) ||
        p->history._length != 2 || p->history._buffer[0] != 512 || p->history._buffer[1] != 1) return false;
    if (p->grid[0][2] != 3 || p->grid[1][0] != 4 || p->grid[1][2] != 6) return false;
    p->flags = 1;
    return true;
  }
  if (strncmp(mode, "tree", 4) == 0) {
    Advanced_Tree *p = sample;
    if (p->id != 1 || p->children._length != 1 || p->children._buffer[0].id != 2 ||
        p->children._buffer[0].children._length != 0) return false;
    p->children._buffer[0].id = 3;
    return true;
  }
  if (strncmp(mode, "update", 6) == 0) {
    Mapping_Update *p = sample;
    if (p->change._d != -1 || p->change._u.state != Mapping_Active || !p->enabled || *p->enabled || p->previous)
      return false;
    *p->enabled = true;
    p->change._d = 7;
    p->change._u.count = 15;
    return true;
  }
  if (strncmp(mode, "mapping", 7) == 0) {
    Mapping_Packet *p = sample;
    if (p->selection._d != Mapping_Active || strcmp(p->selection._u.text, "ready") ||
        p->modes._length != 2 || p->modes._buffer[0] != Mapping_Idle || p->modes._buffer[1] != Mapping_Paused ||
        !p->measurement || *p->measurement != 3.25 || p->comment || p->tail != 42) return false;
    p->selection._d = Mapping_Paused;
    p->selection._u.numbers[0] = 17;
    p->selection._u.numbers[1] = -9;
    *p->measurement = 4.5;
    return true;
  }
  if (strcmp(mode, "keyed") == 0) {
    Devices_Reading *p = sample;
    if (p->sensor != 3 || strcmp(p->site, "Hamburg") || p->temperature != 19.5) return false;
    p->temperature = 20;
    return true;
  }
  if (strcmp(mode, "plain") == 0) {
    Xcdr_Plain *p = sample;
    if (p->tag != 7 || p->serial != INT64_C(0x0102030405060708) || p->amount != 1.25 || p->numbers._length != 2 || p->numbers._buffer[0] != -1 || p->numbers._buffer[1] != INT64_MAX) return false;
    p->tag = 10; return true;
  }
  if (strcmp(mode, "appendable") == 0) {
    Xcdr_App *p = sample; if (!app_ok(p)) return false; strcpy(p->text, "C to TypeScript"); p->added = 99; return true;
  }
  if (strcmp(mode, "mutable") == 0) {
    Xcdr_Mut *p = sample; if (!mut_ok(p)) return false; strcpy(p->text, "C to TypeScript"); p->future = 99; p->app.added = 99; return true;
  }
  Xcdr_Nested *p = sample;
  if (p->tag != 7 || !app_ok(&p->app) || !mut_ok(&p->mut) || p->lists._length != 2 ||
      p->lists._buffer[0]._length != 2 || p->lists._buffer[0]._buffer[0] != 1 || p->lists._buffer[0]._buffer[1] != 2 ||
      p->lists._buffer[1]._length != 1 || p->lists._buffer[1]._buffer[0] != -3) return false;
  p->tag = 10; p->app.added = 99; p->mut.future = 99; p->mut.app.added = 99; return true;
}
int main(int argc, char **argv) {
  if (argc != 3) return 1;
  const char *mode = argv[1], *suffix = argv[2];
  const bool legacy = strncmp(mode, "legacy", 6) == 0;
  const bool keyed = legacy || strcmp(mode, "keyed") == 0;
  dds_instance_handle_t received = DDS_HANDLE_NIL;
  const dds_topic_descriptor_t *desc =
    strncmp(mode, "legacy", 6) == 0 ? &LegacyReading_desc :
    strncmp(mode, "text", 4) == 0 ? &Complete_Text_desc :
    strcmp(mode, "record1") == 0 ? &Complete_Record_desc :
    strcmp(mode, "parameters1") == 0 ? &Complete_Parameters_desc :
    strncmp(mode, "update", 6) == 0 ? &Mapping_Update_desc :
    strncmp(mode, "derived", 7) == 0 ? &Advanced_Derived_desc :
    strncmp(mode, "tree", 4) == 0 ? &Advanced_Tree_desc :
    strncmp(mode, "mapping", 7) == 0 ? &Mapping_Packet_desc :
    keyed ? &Devices_Reading_desc : strcmp(mode, "plain") == 0 ? &Xcdr_Plain_desc :
    strcmp(mode, "appendable") == 0 ? &Xcdr_App_desc : strcmp(mode, "mutable") == 0 ? &Xcdr_Mut_desc : &Xcdr_Nested_desc;
  char out_name[160], back_name[160];
  snprintf(out_name, sizeof(out_name), "DDSTS_Xcdr_Out_%s", suffix);
  snprintf(back_name, sizeof(back_name), "DDSTS_Xcdr_Back_%s", suffix);
  dds_entity_t participant = dds_create_participant(0, NULL, NULL); if (participant < 0) return 2;
  dds_entity_t out = dds_create_topic(participant, desc, out_name, NULL, NULL);
  dds_entity_t back = dds_create_topic(participant, desc, back_name, NULL, NULL);
  dds_qos_t *qos = dds_create_qos();
  dds_qset_reliability(qos, DDS_RELIABILITY_RELIABLE, DDS_MSECS(100));
  dds_data_representation_id_t rep = strchr(mode, '1') ? DDS_DATA_REPRESENTATION_XCDR1 : DDS_DATA_REPRESENTATION_XCDR2;
  dds_qset_data_representation(qos, 1, &rep);
  dds_entity_t reader = dds_create_reader(participant, out, qos, NULL);
  dds_entity_t writer = dds_create_writer(participant, back, qos, NULL); dds_delete_qos(qos);
  if (out < 0 || back < 0 || reader < 0 || writer < 0) { dds_delete(participant); return 3; }
  int result = 4;
  for (int i = 0; i < 150; i++) {
    void *sample = NULL; dds_sample_info_t info;
    dds_return_t n = dds_take(reader, &sample, &info, 1, 1);
    if (n < 0) break;
    if (n == 1) {
      if (keyed && received && info.instance_handle == received && info.instance_state == DDS_NOT_ALIVE_DISPOSED_INSTANCE_STATE) {
        Devices_Reading key = { .sensor = 3, .site = "Hamburg" };
        LegacyReading old_key = { .sensor = 3, .site = L"\u6771\u4eac" };
        if (dds_dispose(writer, legacy ? (void *)&old_key : (void *)&key) == DDS_RETCODE_OK && dds_wait_for_acks(writer, DDS_SECS(2)) == DDS_RETCODE_OK)
          result = 0;
      } else if (info.valid_data && !received) {
        if (!check_and_update(mode, sample)) {
          fprintf(stderr, "Invalid %s sample decoded by C peer\n", mode);
          dds_return_loan(reader, &sample, 1); result = 5; break;
        }
        dds_publication_matched_status_t matched;
        for (int j = 0; j < 30; j++) {
          if (dds_get_publication_matched_status(writer, &matched) == DDS_RETCODE_OK && matched.current_count) break;
          dds_sleepfor(DDS_MSECS(100));
        }
        if (dds_write(writer, sample) == DDS_RETCODE_OK && dds_wait_for_acks(writer, DDS_SECS(2)) == DDS_RETCODE_OK) {
          if (keyed) received = info.instance_handle;
          else result = 0;
        }
      }
      dds_return_loan(reader, &sample, n);
      if (result == 0) break;
    }
    dds_sleepfor(DDS_MSECS(100));
  }
  if (result) fprintf(stderr, "XCDR C peer %s failed: %d\n", mode, result);
  dds_delete(participant); return result;
}
