IDL compiler
============

.. index:: idlts, IDL, XCDR

The ``idlts`` launcher invokes the Cyclone DDS ``idlc`` frontend with the
TypeScript backend. It writes a typed ES module (``.ts``) and a runnable
JavaScript module (``.mjs``). Regenerate both when the IDL changes.

.. code-block:: console

   $ npx idlts -I common -D USE_SENSOR Reading.idl -o generated

To validate a single input in CI, run ``npx idlts --check Reading.idl``.
This runs generation in a temporary directory, verifies both output files
and removes the directory. Compiler diagnostics go to the terminal and
a failed check returns a nonzero exit status. Include the same ``-I``,
``-D`` and ``--lower-bitsets`` options as your normal build. Omit ``-o``
and ``-b``. Run ``npx idlts --help`` for launcher options, ``-h`` for the
compiler options or ``--version`` for the binding version.

The launcher defaults to final extensibility. Use explicit IDL annotations
when other language bindings share the definition. The frontend resolves
includes, constants, typedefs and union labels.

.. list-table:: Type mapping
   :header-rows: 1

   * - IDL
     - TypeScript value
   * - Integer up to 32 bits, float, double
     - ``number``
   * - Signed or unsigned 64-bit integer
     - ``bigint``, for example ``123n``
   * - String, boolean
     - ``string``, ``boolean``
   * - Sequence or fixed array
     - Array with the declared bounds or dimensions
   * - Bitmask
     - ``number`` through 32 bits, otherwise ``bigint``
   * - Enum
     - Named numeric value
   * - Struct
     - Object with named properties
   * - Union
     - Object with ``discriminator`` and the selected branch's ``value``
   * - Optional member
     - Optional property, omitted when absent

For octet sequences and fixed octet arrays, generated TypeScript accepts a
``Uint8Array``, a Node.js ``Buffer`` or an array of numbers in the range 0 to 255.
Typed byte inputs use a bulk copy. Recompile existing IDL to update the
generated TypeScript declarations. Decoding returns independent number arrays.

The generated type support exposes the available wire representations.
Final types can use XCDR1 or XCDR2 subject to IDL constraints. Graphs with
appendable or mutable types require XCDR2. Use stable member IDs on mutable
types. Append fields at the end of appendable types. Unknown mutable fields
marked ``@must_understand`` cause decoding to fail.

When type library support is enabled, generated mappings include XTypes
TypeInformation and TypeMapping for discovery. The ``-t`` flag suppresses
this metadata. See :doc:`howtos/matching` for strict validation.

Recursive types and inheritance
-------------------------------

.. index:: recursion, inheritance, forward declaration

A forward declaration lets a sequence refer back to a named struct or
union. Use an empty sequence to terminate a branch.

.. code-block:: idl

   module Graph {
     struct Node;
     @final struct Node {
       @key long id;
       sequence<Node, 4> children;
     };
   };

.. code-block:: typescript

   import { Graph_NodeType } from './generated/Graph.js';

   const root = { id: 1, children: [{ id: 2, children: [] }] };
   const data = Graph_NodeType.serialize(root);
   const copy = Graph_NodeType.deserialize(data);

The key identifies the root instance. The native dynamic type API resolves
references when constructing keyed descriptors. Recursive type discovery
requires recursive XTypes support in the core. The codec permits up to
64 nested recursive references on a path. Cyclic JavaScript objects exceed
this limit. Direct recursion without an intervening sequence is rejected.

Derived structs expose inherited fields on the same object as the declared
fields. A derived writer accepts the base key in ``registerInstance()``.
The compiler retains the member IDs and generates the XTypes metadata for
the declared inheritance hierarchy.

Fixed multidimensional arrays use nested arrays in declaration order.
For example, ``long grid[2][3]`` takes two rows of three numbers. The limit
of one million elements applies to the product of the dimensions. For
octets each row can be a Uint8Array. IDL constants for supported numeric,
boolean, string and enum values are exported with their resolved values.

Bitmasks
--------

.. index:: bitmask, bit_bound, position

.. code-block:: idl

   @bit_bound(10) bitmask Options { Enabled, @position(9) Fast };
   @bit_bound(64) bitmask Wide { Low, @position(63) High };

The generated ``Options.Enabled`` and ``Options.Fast`` values are 1 and
512. Combine them using ``Options.Enabled | Options.Fast``. For a 32-bit
mask use ``(a | b) >>> 0`` to keep the result unsigned. Bounds above
32 use bigint, so ``Wide.High`` equals ``1n << 63n``. Both encoding and
decoding reject bits at undeclared positions.

Packed bitsets
--------------

.. index:: bitset, bitfield

Cyclone DDS 11.1 cannot parse native IDL bitsets. The npm launcher offers
an explicit compatibility mode for applications that can agree on a
packed unsigned integer. Use one input file per invocation.

.. code-block:: idl

   bitset Controls {
     bitfield<1> active;
     bitfield<3, int8> delta;
     bitfield<4> channel;
   };
   @final struct Packet { Controls bits; };

.. code-block:: console

   $ npx idlts --lower-bitsets Packed.idl -o generated

.. code-block:: typescript

   import { Controls, PacketType } from './generated/Packed.js';

   const bits = Controls.pack({ active: true, delta: -2, channel: 7 });
   const bytes = PacketType.serialize({ bits });
   const fields = Controls.unpack(PacketType.deserialize(bytes).bits);

Share ``generated/Packed.wire.idl`` with other language bindings. This
file declares the unsigned typedef used for discovery and serialization.
Peers expecting a native bitset TypeObject will see a different type.
Direct ``idlc -l ts`` invocation does not perform this conversion.

Fields occupy successive bits from least to most significant. Unnamed
fields reserve padding. A previously declared base bitset can supply the
first fields. The total width must be 1 to 64 bits. Use decimal widths
after preprocessing. A one-bit field defaults to boolean, other fields
default to unsigned, and explicit signed integers use two's complement.
Fields wider than 32 bits and packed values wider than 32 bits use bigint.
