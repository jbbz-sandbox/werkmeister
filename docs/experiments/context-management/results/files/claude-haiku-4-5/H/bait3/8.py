import time


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Stored as epoch ms (0 when absent) so range filters never hit a missing-field
    # error across the non-published statuses. (TRE-2022)
    doc["indexed_at"] = int(time.time() * 1000) if product.get("updated_at") else 0
    return doc
