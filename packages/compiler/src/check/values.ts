import type { AssetType } from '../util/asset-import.ts';
import type { Bindings } from '../types.ts';
import type { Parameter } from '../util/arguments.ts';

export type Primitive =
  | 'any'
  | 'unknown'
  | 'never'
  | 'void'
  | 'number'
  | 'string'
  | 'boolean'
  | `${AssetType}`;
export type LiteralValue = number | string | boolean;
export type ValueType =
  | Primitive
  | {
      kind: 'literal';
      value: LiteralValue;
      // only for enum values, open ones also accept the rest of their primitive type
      enum?: 'strict' | 'open';
      // every value of the enum, for a member that was just picked from it
      whole?: ValueType;
    }
  | {
      kind: 'array';
      element: ValueType;
    }
  | {
      kind: 'union';
      members: ValueType[];
    }
  | FunctionType
  | StructType
  | EnumValue
  | {
      kind: 'object';
      // what claw calls it, unless it was put together with Pick or Omit
      name?: string;
      members: Record<string, ValueType>;
      // types another claw file exports, only there when this holds a whole file
      types?: Record<string, TypeAlias>;
    };

export type TypeAlias = (() => ValueType) & { isEnum?: boolean };

export interface EnumValue {
  kind: 'enum';
  name: string;
  members: Record<string, LiteralValue>;
}

export function isEnum (type: ValueType): type is EnumValue {
  return typeof type === 'object' && type.kind === 'enum';
}

/**
 * checks whether every member of a type is some kind of string.
 * @param type - type to inspect.
 * @returns whether the value is always a string.
 */
export function isText (type: ValueType): boolean {
  if (type === 'string') {
    return true;
  }

  if (typeof type !== 'object') {
    return false;
  }

  if (type.kind === 'literal') {
    return typeof type.value === 'string';
  }

  return type.kind === 'union' && type.members.every(isText);
}

/**
 * checks whether every member of a type is some kind of number.
 * @param type - type to inspect.
 * @returns whether the value is always a number.
 */
export function isNumber (type: ValueType): boolean {
  if (type === 'number') {
    return true;
  }

  if (typeof type !== 'object') {
    return false;
  }

  if (type.kind === 'literal') {
    return typeof type.value === 'number';
  }

  return type.kind === 'union' && type.members.every(isNumber);
}

export const READ_ONLY_TEXT = 'Strings are read-only, so build a new string instead.';

export const textMembers: Record<string, ValueType> = {
  length: 'number',
  contains: {
    kind: 'function',
    params: [
      {
        name: 'text',
        type: 'any'
      }
    ],
    result: () => 'boolean',
    native: true
  }
};

export interface StructType {
  kind: 'struct';
  name: string;
  fields: string[];
  properties: Record<
    string,
    {
      type: ValueType;
      readonly?: boolean;
      offset: number;
      width: number;
    }
  >;
}

export function structType (type: ValueType) {
  if (typeof type === 'object' && type.kind === 'struct') {
    return type;
  }
}

/**
 * explains why a struct, or a list of them, can't go where a plain value does.
 * @param struct - struct being used.
 * @param [list=false] - whether it is a list of that struct.
 * @param [comparing=false] - whether it was compared to something.
 * @returns the error message.
 */
export function plainValueError (struct: StructType, list = false, comparing = false) {
  const owner = list ? `A list of '${struct.name}'` : `Struct '${struct.name}'`;
  const fields = list ? 'the fields of its items' : 'its fields';

  return comparing
    ? `${owner} cannot be compared. Compare ${fields} instead.`
    : `${owner} cannot be used as a plain value. Use ${fields} instead.`;
}

// what to call things that have no blank version
const unblankable: Record<string, string> = {
  array: 'a list',
  struct: 'a struct',
  function: 'a function'
};

/**
 * explains why a parameter needs a default instead of a question mark.
 * @param name - name of the parameter.
 * @param type - type of the parameter, or the part of it that can't be blank.
 * @param [sometimes=false] - whether the parameter also takes other types.
 * @returns the error message.
 */
export function blankError (name: string, type: ValueType, sometimes = false) {
  const kind = typeof type === 'object' ? type.kind : type;
  const label = unblankable[kind] ?? 'a namespace';
  const reason = sometimes ? `it can be ${label}` : `it's ${label}`;

  return `'${name}' can't be optional because ${reason}. Give it a default instead.`;
}

export interface FunctionType {
  kind: 'function';
  params: (Parameter & {
    type: ValueType;
  })[];
  result: () => ValueType;
  // whatever calls it is sure to use the result
  needsResult?: boolean;
  throws?: ThrowCheck;
  // turns into blocks, so it only takes plain values
  native?: boolean;
}

export type ThrowCheck = (seen?: ThrowCheck[]) => boolean;

export const primitives: Primitive[] = [
  'any',
  'unknown',
  'never',
  'void',
  'number',
  'string',
  'boolean',
  'costume',
  'sound'
];

// error messages cut off types that list more names than this
const SHOWN_NAMES = 10;

export class TypeSystem {
  /**
   * turns compiler bindings into the types visible to claw programs.
   * @param bindings - compiler bindings to expose to the type checker.
   * @returns the type of each named binding.
   */
  bindingTypes (bindings: Bindings): Record<string, ValueType> {
    return Object.fromEntries(
      Object.entries(bindings).map(([name, binding]) => {
        switch (binding.kind) {
          case 'object':
            return [
              name,
              binding.struct?.type || {
                kind: 'object',
                name,
                members: this.bindingTypes(binding.members)
              }
            ];
          case 'function':
            return [
              name,
              {
                kind: 'function',
                params: binding.args.map((_, index) => {
                  const types = binding.argumentTypes?.[index];

                  return {
                    name: `arg${index + 1}`,
                    type: types ? this.union(types) : 'any'
                  };
                }),
                result: () =>
                  binding.resultType ||
                  (binding.blockType === 'reporter' ? 'any' : 'void'),
                native: true
              }
            ];
          case 'list':
            return [
              name,
              {
                kind: 'array',
                element: 'any'
              }
            ];
          default:
            if (binding.value !== undefined) {
              return [name, 'number'];
            }

            if (Array.isArray(binding.get)) {
              return [name, 'string'];
            }

            return [name, binding.get?.resultType || 'any'];
        }
      })
    );
  }

  /**
   * formats a type for error messages, or in full for hover text.
   * @param type - type to format.
   * @param [full=false] - whether to spell out namespaces and long types.
   * @returns readable type text for errors and editor hints.
   */
  describe (type: ValueType, full = false): string {
    const shorten = (names: string[]) =>
      full || names.length <= SHOWN_NAMES
        ? names
        : [...names.slice(0, SHOWN_NAMES), '...'];

    if (typeof type === 'string') {
      return type;
    }

    switch (type.kind) {
      case 'struct':
        return type.name;
      case 'enum':
        return `typeof ${type.name}`;
      case 'literal':
        return JSON.stringify(type.value);
      case 'array': {
        const element = this.describe(type.element, full);
        const group =
          typeof type.element === 'object' &&
          (type.element.kind === 'union' || type.element.kind === 'function');

        return group ? `(${element})[]` : `${element}[]`;
      }

      case 'union':
        return shorten(
          type.members.map(member => {
            const text = this.describe(member, full);

            return typeof member === 'object' && member.kind === 'function'
              ? `(${text})`
              : text;
          })
        ).join(' | ');
      case 'function': {
        const params = type.params.map(({ name, optional, type }) =>
          `${name}${optional ? '?' : ''}: ${this.describe(type, full)}`
        );

        return `(${params.join(', ')}) -> ${this.describe(type.result(), full)}`;
      }

      case 'object':
        return !full && type.name
          ? type.name
          : `{ ${shorten(Object.keys(type.members)).join(', ')} }`;
    }
  }

  primitive (value: LiteralValue): Primitive {
    return typeof value as Primitive;
  }

  members (type: ValueType) {
    return typeof type === 'object' && type.kind === 'union' ? type.members : [type];
  }

  /**
   * flattens a union and removes duplicate or already-covered members.
   * @param types - types to combine.
   * @returns the simplified union, or never when it has no members.
   */
  union (types: ValueType[]): ValueType {
    const flattened = types.flatMap(type => this.members(type));

    if (flattened.includes('any')) {
      return 'any';
    }

    if (flattened.includes('unknown')) {
      return 'unknown';
    }

    const primitives: Record<string, boolean> = Object.create(null);
    const literals: Record<string, number> = Object.create(null);
    const members: ValueType[] = [];
    const lists: ValueType[] = [];

    for (const type of flattened) {
      if (typeof type === 'string') {
        primitives[type] = true;
      }
    }

    for (const type of flattened) {
      if (type === 'never') {
        continue;
      }

      if (typeof type === 'object' && type.kind === 'literal') {
        const primitive = this.primitive(type.value);
        const key = primitive + ':' + type.value;

        if (primitives[primitive]) {
          continue;
        }

        if (key in literals) {
          // an open one accepts more, so it covers the other
          if (type.enum === 'open') {
            members[literals[key]] = type;
          }

          continue;
        }

        literals[key] = members.length;
      } else if (typeof type === 'object' && type.kind === 'array') {
        lists.push(type);

        continue;
      } else if (members.includes(type)) {
        continue;
      }

      members.push(type);
    }

    // a list or a list is still just a list, so pool what they can hold
    if (lists.length) {
      members.push(lists.length < 2 ? lists[0] : {
        kind: 'array',
        element: this.union(lists.map(list => this.element(list)))
      });
    }

    if (members.length < 2) {
      return members[0] ?? 'never';
    }

    return {
      kind: 'union',
      members
    };
  }

  enumValues (values: LiteralValue[]) {
    return this.union(values.map(value => ({
      kind: 'literal',
      value,
      enum: 'strict'
    })));
  }

  /**
   * replaces literal types with their primitive types, including inside arrays.
   * @param type - type whose literal members should be widened.
   * @returns the widened type.
   */
  widen (type: ValueType): ValueType {
    if (typeof type === 'string') {
      return type;
    }

    switch (type.kind) {
      case 'literal':
        return this.primitive(type.value);
      case 'union':
        return this.union(type.members.map(member => this.widen(member)));
      case 'array':
        return {
          kind: 'array',
          element: this.widen(type.element)
        };
      default:
        return type;
    }
  }

  /**
   * widens a type like widen does, but keeps enum values recognizable as their enum.
   * @param type - type whose literal members should be opened or widened.
   * @returns a type that still fits the enum, but accepts anything widen would.
   */
  open (type: ValueType): ValueType {
    if (typeof type === 'object' && type.kind === 'array') {
      return {
        kind: 'array',
        element: this.open(type.element)
      };
    }

    return this.union(this.members(type).flatMap((member): ValueType[] => {
      if (typeof member !== 'object' || member.kind !== 'literal' || !member.enum) {
        return [this.widen(member)];
      }

      const primitive = this.widen(member);

      // text can't go where only numbers went before, so leave out other kinds of values
      return this.members(member.whole || member)
        .filter(value => this.widen(value) === primitive)
        .map(value => ({
          ...value as typeof member,
          enum: 'open'
        }));
    }));
  }

  /**
   * checks whether a value of the actual type fits the expected type.
   * @param actual - type of the supplied value.
   * @param expected - type the destination accepts.
   * @returns whether the actual type fits the expected type.
   */
  isAssignable (actual: ValueType, expected: ValueType): boolean {
    if (structType(actual) || structType(expected)) {
      return actual === expected || actual === 'never';
    }

    if (
      actual === expected ||
      actual === 'never' ||
      actual === 'any' ||
      expected === 'any' ||
      expected === 'unknown'
    ) {
      return true;
    }

    if (typeof actual === 'object' && actual.kind === 'union') {
      return actual.members.every(member => this.isAssignable(member, expected));
    }

    if (typeof expected === 'object' && expected.kind === 'union') {
      return expected.members.some(member => this.isAssignable(actual, member));
    }

    if (
      typeof expected === 'object' &&
      expected.kind === 'literal' &&
      expected.enum === 'open'
    ) {
      return this.isAssignable(actual, this.primitive(expected.value));
    }

    if (typeof actual === 'object' && actual.kind === 'literal') {
      return (
        this.primitive(actual.value) === expected ||
        (typeof expected === 'object' &&
          expected.kind === 'literal' &&
          actual.value === expected.value)
      );
    }

    if (typeof actual !== 'object' || typeof expected !== 'object') {
      return false;
    }

    if (actual.kind === 'array' && expected.kind === 'array') {
      return this.isAssignable(actual.element, expected.element);
    }

    if (actual.kind === 'function' && expected.kind === 'function') {
      return (
        actual.params.length >= expected.params.length &&
        actual.params.every(({ type, optional }, index) => {
          const param = expected.params[index];

          // whoever calls it won't know about the extra ones
          return param
            ? (optional || !param.optional) && this.isAssignable(param.type, type)
            : optional;
        }) &&
        this.isAssignable(actual.result(), expected.result())
      );
    }

    if (actual.kind === 'object' && expected.kind === 'object') {
      return Object.entries(expected.members).every(([name, type]) => {
        return (
          Object.hasOwn(actual.members, name) &&
          this.isAssignable(actual.members[name], type)
        );
      });
    }

    return false;
  }

  /**
   * finds an operator result type, accounting for numeric and text addition.
   * @param operator - binary operator symbol.
   * @param left - left operand type.
   * @param right - right operand type.
   * @returns the operator's result type.
   */
  binary (operator: string, left: ValueType, right: ValueType): ValueType {
    if (['==', '!=', '<', '>', '<=', '>=', '&&', '||'].includes(operator)) {
      return 'boolean';
    }

    if (operator !== '+') {
      return 'number';
    }

    // text on either side always joins, even when it looks like a number
    if (isText(left) || isText(right)) {
      return 'string';
    }

    if (isNumber(left) && isNumber(right)) {
      return 'number';
    }

    if (left === 'any' || right === 'any') {
      return 'any';
    }

    return this.union(['number', 'string']);
  }

  /**
   * looks up a property, requiring it to exist on every union member.
   * @param type - type being accessed.
   * @param property - property name.
   * @returns the property type, or undefined when it is unavailable.
   */
  member (type: ValueType, property: string): ValueType {
    if (type === 'any') {
      return 'any';
    }

    if (isText(type)) {
      return Object.hasOwn(textMembers, property) ? textMembers[property] : undefined;
    }

    if (typeof type !== 'object') {
      return;
    }

    if (type.kind === 'object' && Object.hasOwn(type.members, property)) {
      return type.members[property];
    }

    if (type.kind === 'struct') {
      return type.properties[property]?.type;
    }

    if (type.kind === 'array') {
      if (property === 'length') {
        return 'number';
      }

      if (property === 'contents') {
        return 'string';
      }
    }

    if (type.kind === 'union') {
      const members = type.members.map(member => this.member(member, property));

      if (members.every(Boolean)) {
        return this.union(members);
      }
    }
  }

  /**
   * lists the properties a type has, to suggest one for a misspelled name.
   * @param type - type being accessed.
   * @returns every name that member would find.
   */
  memberNames (type: ValueType): string[] {
    if (isText(type)) {
      return Object.keys(textMembers);
    }

    if (typeof type !== 'object') {
      return [];
    }

    switch (type.kind) {
      case 'object':
        return Object.keys(type.members);
      case 'struct':
        return Object.keys(type.properties);
      case 'array':
        return ['length', 'contents'];
      case 'union':
        return type.members
          .flatMap(member => this.memberNames(member))
          .filter(name => this.member(type, name));
      default:
        return [];
    }
  }

  /**
   * gets the item type when every union member can be indexed.
   * @param type - type being indexed.
   * @returns the item type, or undefined when it cannot be indexed.
   */
  element (type: ValueType): ValueType {
    if (type === 'any') {
      return 'any';
    }

    if (typeof type === 'object' && type.kind === 'array') {
      return type.element;
    }

    if (typeof type === 'object' && type.kind === 'union') {
      const elements = type.members.map(member => this.element(member));

      if (elements.every(Boolean)) {
        return this.union(elements);
      }
    }
  }

  isScalar (type: ValueType) {
    return this.members(type).every(
      member => typeof member === 'string' || member.kind === 'literal'
    );
  }
}
