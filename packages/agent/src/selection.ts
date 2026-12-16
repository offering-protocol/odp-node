import addFormats from "ajv-formats";
import {
  OdpValidationError,
  type FilterDefinition,
  type FilterType,
  type OfferingSearchRequest
} from "@offering-protocol/core";
import type { SearchCapabilityCatalog } from "./capabilities.js";

export function selectionState() {
  return {
    filters: { unresolved: false, quarantined: new Set<string>() },
    sorts: { unresolved: false, quarantined: new Set<string>() }
  };
}
export type SelectionState = ReturnType<typeof selectionState>;

// Use the format validators directly so importing the client never compiles a schema.
function validDate(format: "date" | "date-time", value: unknown): boolean {
  const validator = addFormats.default.get(format, "full");
  // ajv-formats exposes the two synchronous string validators through a union
  // that also covers numeric and asynchronous formats.
  const { validate } = validator as { validate: (input: string) => boolean };
  return typeof value === "string" && validate(value);
}

function key(kind: FilterType, value: unknown): unknown {
  switch (kind) {
    case "string":
      return typeof value === "string" ? value : undefined;
    case "boolean":
      return typeof value === "boolean" ? value : undefined;
    case "integer":
      return Number.isInteger(value) ? value : undefined;
    case "number":
      return Number.isFinite(value) ? value : undefined;
    case "date":
      return validDate("date", value) ? value : undefined;
    case "decimal": {
      if (typeof value !== "string" || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(value))
        return undefined;
      const decimal = value.includes(".") ? value.replace(/0+$/u, "").replace(/\.$/u, "") : value;
      return decimal === "-0" ? "0" : decimal;
    }
    case "date-time": {
      if (typeof value !== "string" || !validDate("date-time", value)) return undefined;
      // Compare UTC minutes separately so sub-millisecond digits and leap seconds survive.
      const parts = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:)(\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/iu.exec(
        value
      );
      if (!parts) return undefined;
      return [
        Date.parse(parts[1] + "00" + parts[4]),
        parts[2],
        parts[3]?.replace(/0+$/u, "") ?? ""
      ].join("/");
    }
  }
}

function validValue(
  definition: FilterDefinition | undefined,
  operator: string,
  value: unknown
): boolean {
  if (operator === "exists") return typeof value === "boolean";
  if (operator !== "in")
    return (
      !Array.isArray(value) &&
      (definition === undefined || key(definition.type, value) !== undefined)
    );
  if (!Array.isArray(value)) return false;
  if (definition === undefined) return true;
  const keys = new Set(value.map((item: unknown) => key(definition.type, item)));
  return !keys.has(undefined) && keys.size === value.length;
}

function invalid(path: string, keyword: string, params: Record<string, unknown>): never {
  throw new OdpValidationError("Offering search request", [
    { path, keyword, params, message: "Unsupported Offering search constraint" }
  ]);
}

export function validateSelection(
  request: OfferingSearchRequest,
  catalog: SearchCapabilityCatalog,
  state: SelectionState,
  missingScope: boolean
): void {
  const unknownAllowed = (kind: keyof SelectionState, id: string) =>
    (missingScope || state[kind].unresolved) && !state[kind].quarantined.has(id);
  for (const [index, expression] of (request.filters ?? []).entries()) {
    // parseOfferingSearchRequest validates the expression shape before capability resolution.
    const { id, operator, value } = expression as {
      id: string;
      operator: FilterDefinition["operators"][number];
      value: unknown;
    };
    const filter = catalog.filters.get(id);
    const path = "/filters/" + index;
    if (filter === undefined && !unknownAllowed("filters", id))
      invalid(path + "/id", "filter", { id });
    if (filter && !filter.operators.includes(operator))
      invalid(path + "/operator", "operator", { id, operator, allowed: filter.operators });
    if (!validValue(filter, operator, value))
      invalid(path + "/value", "value", {
        id,
        operator,
        expected: operator === "exists" ? "boolean" : (filter?.type ?? "scalar")
      });
  }
  if (
    request.sort !== undefined &&
    !catalog.sorts.has(request.sort) &&
    !unknownAllowed("sorts", request.sort)
  )
    invalid("/sort", "sort", { id: request.sort });
  const unsupported = request.refinements?.filter((id) => {
    const filter = catalog.filters.get(id);
    return filter === undefined ? !unknownAllowed("filters", id) : filter.refinable !== true;
  });
  if (unsupported?.length) invalid("/refinements", "refinement", { ids: unsupported });
}
