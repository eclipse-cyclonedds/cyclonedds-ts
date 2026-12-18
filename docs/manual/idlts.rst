IDL compiler
============

.. index:: idlts, IDL, XCDR

The ``idlts`` launcher invokes the Cyclone DDS ``idlc`` frontend with the
TypeScript backend. It writes a typed ES module (``.ts``) and a runnable
JavaScript module (``.mjs``). Regenerate both when the IDL changes.

.. code-block:: console

   $ npx idlts -I common -D USE_SENSOR Reading.idl -o generated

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
