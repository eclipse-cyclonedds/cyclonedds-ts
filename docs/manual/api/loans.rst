Loaned samples and shared memory
=================================

.. index:: loaned samples, shared memory, PSMX, zero-copy

For one decoded value, use ``reader.takeOne(filter)``. It selects the
same sample as ``reader.take(1, filter)[0]`` and returns ``undefined``
if there is no value. Use ``takeWithInfo`` for instance state changes.

Borrow serialized data
----------------------

With the generated HelloWorld type and matched endpoints, the following
example writes directly into native storage and borrows available frames.
Delivery can be asynchronous. Wait for data before taking from a remote writer.

.. code-block:: typescript

   writer.writeLoaned({ userID: 1, message: 'hello', payload: [1, 2] }, 128);
   const batch = reader.takeLoaned(8);
   try {
     for (const { data, info, zeroCopy, viaPsmx } of batch.samples) {
       if (!data) continue;  // Instance notification without a value
       const msg = HelloWorld_MsgType.deserialize(data, { octets: 'view' });
       console.log(info.instanceHandle, msg.payload.length, zeroCopy, viaPsmx);
     }
   } finally {
     batch.returnLoan();
   }

``writeLoaned(value, capacity)`` requires unkeyed type support with
``serializeInto``. Capacity is in bytes, including the CDR header and
padding, from 4 bytes through 16 MiB. An undersized buffer throws before
publication. The encoder must finish synchronously. To reuse your own
storage, call ``type.serializeInto(value, destination)`` and use the
returned byte count to slice the destination.

``takeLoaned(max, filter)`` removes up to ``max`` samples (default 32).
It accepts state filters. Readers with a JavaScript query or content
filter must use the ordinary read or take methods. Each valid sample has
a serialized ``Uint8Array``. When ``zeroCopy`` is true, the view refers
directly to an exclusively owned native frame. Keyed samples and frames
still shared with other readers or retained by DDS use isolated copies.
This flag describes only the native-to-JavaScript boundary.

.. warning::

   Treat loan buffers as borrowed. Never transfer them, mark them with
   ``markAsUntransferable`` or pass them to asynchronous I/O that could
   outlive the loan. Marking a native buffer can abort Node.js during
   detachment. Use ``Uint8Array.from(data)`` to keep an independent copy.

Closing the reader leaves outstanding batches valid. Calling ``returnLoan()``
detaches all batch buffers and any octet views derived from them. Repeated
calls are safe. The default ``deserialize(data)`` copies octets so decoded
values can outlive the batch.

Select a shared memory transport
--------------------------------

Configure a PSMX plugin in Cyclone DDS before creating a participant.
Pass ``{ psmxInstances: ['local'], requireSharedMemory: true }`` to both
``createReader`` and ``createWriter`` to select a configured instance and
fail creation if shared memory is unavailable. Omit ``psmxInstances`` to
use the configured defaults or pass ``[]`` to disable PSMX.

``sharedMemoryAvailable`` reports endpoint capability. Transport selection
also depends on the matched peer. ``viaPsmx`` indicates that the binding
reconstructed this frame from serialized PSMX data. The binding copies
that data during reconstruction and does not map raw native C structures.
See :ref:`test-shared-memory` for a two-process check.
