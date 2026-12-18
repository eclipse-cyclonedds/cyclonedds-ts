"""Independent Python mapping of Devices::Reading from test/interop/Xcdr.idl."""
import sys
import time
from dataclasses import dataclass

from cyclonedds.core import InstanceState
from cyclonedds.domain import DomainParticipant
from cyclonedds.idl import IdlStruct, annotations, types
from cyclonedds.pub import DataWriter
from cyclonedds.qos import Policy, Qos
from cyclonedds.sub import DataReader
from cyclonedds.topic import Topic
from cyclonedds.util import duration


@dataclass
@annotations.final
class Reading(IdlStruct, typename="Devices.Reading"):
    label: types.bounded_str[64]
    sensor: types.uint32
    annotations.key("sensor")
    site: types.bounded_str[32]
    annotations.key("site")
    temperature: types.float64


def exchange(prefix, representation):
    participant = DomainParticipant(0)
    qos = Qos(
        Policy.Reliability.Reliable(max_blocking_time=duration(seconds=1)),
        Policy.DataRepresentation(use_cdrv0_representation=representation == "xcdr1",
                                  use_xcdrv2_representation=representation == "xcdr2"),
    )
    reader = DataReader(participant, Topic(participant, prefix + "_request", Reading), qos=qos)
    writer = DataWriter(participant, Topic(participant, prefix + "_reply", Reading), qos=qos)
    expected = Reading("Sensor 🌍", 4294967295, "München", -17.25)
    reply = Reading("Python ✓", expected.sensor, expected.site, 42.125)
    deadline = time.monotonic() + 15
    responded = False
    while time.monotonic() < deadline:
        if writer.get_matched_subscriptions():
            for sample in reader.take(8):
                if sample.sample_info.valid_data:
                    if sample != expected:
                        raise ValueError(f"Unexpected TypeScript sample {sample!r}")
                    writer.write(reply)
                    responded = True
                elif responded and sample.sample_info.instance_state == InstanceState.NotAliveDisposed:
                    writer.dispose(reply)
                    if not writer.wait_for_acks(duration(seconds=2)):
                        raise TimeoutError("Disposal not acknowledged")
                    return
        time.sleep(0.01)
    raise TimeoutError(f"Python exchange timed out, responded={responded}")


if __name__ == "__main__":
    exchange(*sys.argv[1:])
