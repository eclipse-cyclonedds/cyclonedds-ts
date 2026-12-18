DomainParticipant
=================

.. index:: DomainParticipant

``new DomainParticipant(domainId = 0)`` joins a domain using the native
Cyclone DDS configuration. Set ``CYCLONEDDS_URI`` before creating it.

``createTopic(name, type)`` binds a generated type support to a topic name
and returns a ``Topic``. Call ``assertLiveliness()`` on the participant for
writers using ``manual-by-participant`` liveliness.
