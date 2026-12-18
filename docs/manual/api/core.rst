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
