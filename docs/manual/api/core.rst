Entities and quality of service
===============================

.. index:: close, Qos

Call ``close()`` on an entity to release it and all its children. Repeated
close calls are safe. Other operations on closed entities throw. Close the
participant in a ``finally`` block, including on cancellation.

Pass a ``Qos`` object to ``createReader`` or ``createWriter``. Durations
are whole milliseconds. Omit policies to keep the DDS defaults.

* ``reliability`` accepts ``best-effort`` or ``reliable``. Explicit reliable
  delivery defaults to ``maxBlockingTimeMs`` of 100.
* ``history`` accepts ``keep-last`` with a positive ``historyDepth`` or
  ``keep-all`` without a depth. Use ``resourceLimits`` to cap ``maxSamples``,
  ``maxInstances`` and ``maxSamplesPerInstance``.
* ``durability`` accepts ``volatile`` or ``transient-local``. Use the latter on
  both endpoints to deliver retained history to late readers.
* ``partitions`` is an array of names. ``dataRepresentation`` selects
  ``xcdr1`` or ``xcdr2``.
* ``deadlineMs`` and ``latencyBudgetMs`` specify timing requirements.
  For manual ``liveliness``, assert it within ``livelinessLeaseDurationMs``.
* ``ownership`` selects ``shared`` or ``exclusive``. ``destinationOrder``
  selects ``reception-timestamp`` or ``source-timestamp``.

Both endpoints expose ``matchedCount`` and ``matchedEndpoints()`` snapshots.
The latter includes handles, topic and type names and optional type IDs.
``incompatibleQosStatus()`` returns the total, change count, last policy ID
and policy name. Reading it resets the change count.

Discovery and lifecycle policies
----------------------------------

* Pass ``{ entityName, userData }`` as the second argument to
  ``new DomainParticipant(domainId, qos)`` or as reader or writer policies.
* Pass ``{ topicData }`` as the third argument to ``createTopic()``.
* Explicit publishers and subscribers accept ``entityName``, ``partitions``,
  ``groupData`` and ``presentation``. Set partitions on the group once.
  Presentation specifies ``accessScope`` (instance, topic or group) and
  optional booleans ``coherentAccess`` and ``orderedAccess``. These policies
  are passed to DDS for matching. Cyclone DDS 11.1 does not implement
  group-wide ordering or coherent delivery.
* Readers accept ``autopurgeNoWriterSamplesDelayMs`` and
  ``autopurgeDisposedSamplesDelayMs``. Each omitted delay is infinite.

Use nonempty names without NUL and supply binary data as a Uint8Array
or Buffer. Discovery metadata can be visible to other participants.
