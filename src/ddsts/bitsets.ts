/** Layout used by idlts --lower-bitsets. Unnamed fields reserve padding. */
export interface BitField {
  readonly name?: string;
  readonly width: number;
  readonly kind: 'boolean' | 'unsigned' | 'signed';
}
type NumberWidth =
  | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16
  | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26 | 27 | 28 | 29 | 30 | 31 | 32;
type FieldValue<F extends BitField> = F['kind'] extends 'boolean' ? boolean :
  F['width'] extends NumberWidth ? number : bigint;
type Values<F extends readonly BitField[]> = {
  [P in F[number] as P extends { name: string } ? P['name'] : never]: FieldValue<P>
};

/** Pack declared fields least-significant first into an unsigned IDL alias. */
export function createBitset<const F extends readonly BitField[], W extends boolean>(fields: F, wide: W) {
  const names = new Set<string>();
  let total = 0;
  const layout = fields.map(({ name, width, kind }) => {
    if (!Number.isInteger(width) || width < 1 || total + width > 64 ||
        !['boolean', 'signed', 'unsigned'].includes(kind) || (kind === 'boolean' && width !== 1))
      throw TypeError('Invalid bitfield width or kind');
    if (name !== undefined) {
      if (!name || names.has(name)) throw TypeError('Duplicate or empty bitfield name');
      names.add(name);
    }
    const offset = BigInt(total);
    total += width;
    return { name, width, kind, offset };
  });
  if (!total || wide !== (total > 32)) throw TypeError('Invalid bitset storage width');
  type Packed = W extends true ? bigint : number;
  return Object.freeze({
    pack(values: Values<F>): Packed {
      let bits = 0n;
      for (const { name, width, kind, offset } of layout) {
        if (name === undefined) continue;
        const value = (values as Record<string, unknown>)[name];
        const expected = kind === 'boolean' ? 'boolean' : width > 32 ? 'bigint' : 'number';
        if (typeof value !== expected || (typeof value === 'number' && !Number.isInteger(value)))
          throw TypeError(name + ' requires ' + expected);
        const n = BigInt(value as number | bigint | boolean);
        const raw = BigInt.asUintN(width, n);
        if ((kind === 'signed' ? BigInt.asIntN(width, raw) : raw) !== n) throw RangeError(name + ' out of range');
        bits |= raw << offset;
      }
      return (wide ? bits : Number(bits)) as Packed;
    },
    unpack(value: Packed): Values<F> {
      if (wide ? typeof value !== 'bigint' : !Number.isInteger(value)) throw TypeError('Invalid packed bitset');
      const bits = BigInt(value);
      if (bits < 0n || bits >> BigInt(total)) throw RangeError('Packed bitset out of range');
      const entries: [string, boolean | bigint | number][] = [];
      for (const { name, width, kind, offset } of layout) {
        if (name === undefined) continue;
        const raw = bits >> offset;
        const n = kind === 'signed' ? BigInt.asIntN(width, raw) : BigInt.asUintN(width, raw);
        entries.push([name, kind === 'boolean' ? !!n : width > 32 ? n : Number(n)]);
      }
      return Object.fromEntries(entries) as Values<F>;
    }
  });
}
