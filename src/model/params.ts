/**
 * Parameters of a component that users make. Its file lists them, the parts in its schematic use
 * them, and every placed copy can have its own values. A part uses one by having "=name" as the
 * value of a setting.
 */
import { SIZES } from "./sizes.ts";
import type { Component, ParamDef, ParamValue, SchematicView } from "./types.ts";

/** Names that every object already has, such as "constructor", would get mixed up with those. */
export const isParamName = (name: string): boolean => !(name in {}) && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);

/** The parameter that a value refers to, or undefined if it is a plain value. */
export const referenceIn = (value: ParamValue | undefined): string | undefined => (typeof value === "string" && value.startsWith("=") ? value.slice(1).trim() : undefined);

/** Everything that can be set on a placed copy. */
export const settingsOf = (component: Component | undefined): readonly ParamDef[] => component?.builtin?.params ?? component?.params ?? [];

/** Says why a setting can't get its value from a parameter, or gives undefined if it can. */
export function whyNoReference(setting: ParamDef, name: string, params: readonly ParamDef[], kind?: string): string | undefined {
  if (kind !== undefined && Object.hasOwn(SIZES, kind) && SIZES[kind]!.name === setting.name) return "the number of pins can't come from a parameter";
  const param = params.find((p) => p.name === name);
  if (!param) return `there is no parameter called "${name}"`;
  if (param.unit !== setting.unit) return `"${name}" is ${param.unit ? `in ${param.unit}` : "a plain number"}, which doesn't fit here`;
  return undefined;
}

/** Changes every use of a parameter, to another name or to a plain value. */
export function replaceReferences(s: SchematicView, name: string, by: ParamValue): SchematicView {
  const uses = (value: ParamValue) => referenceIn(value) === name;
  if (!s.instances.some((i) => Object.values(i.params).some(uses))) return s;
  return { ...s, instances: s.instances.map((i) => ({ ...i, params: Object.fromEntries(Object.entries(i.params).map(([k, v]) => [k, uses(v) ? by : v])) })) };
}
