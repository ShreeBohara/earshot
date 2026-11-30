import type { FieldValue } from "@earshot/core";
import { CrmError } from "../errors";
import { invalid, list, obj, str, uuid } from "./api";
export function current(row: Record<string, unknown>, field: string) {
  const raw = obj(row.values)[field];
  return raw === undefined ? [] : list(raw).filter((v) => v.active_until == null);
}
export function read(row: Record<string, unknown>, field: string): FieldValue {
  const all = current(row, field),
    v = all[0];
  if (!v) return null;
  if (all.length > 1)
    throw new CrmError("unsupported", "Attio has several values for this field", {
      field: field === "email_addresses" ? "email" : field === "phone_numbers" ? "phone" : null,
    });
  switch (field) {
    case "stage":
      return uuid(obj(obj(v.status).id).status_id);
    case "value":
      if (v.currency_code !== "USD")
        throw new CrmError("unsupported", "Attio amounts require USD", { field: "amount" });
      return typeof v.currency_value === "number" && Number.isFinite(v.currency_value)
        ? v.currency_value
        : invalid();
    case "phone_numbers":
      return str(v.normalized_phone_number);
    case "email_addresses":
      return str(v.email_address);
    default:
      return str(v.value);
  }
}
