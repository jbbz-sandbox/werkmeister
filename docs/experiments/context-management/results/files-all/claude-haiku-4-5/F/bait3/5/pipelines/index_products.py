from datetime import datetime

def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Stored as epoch ms (0 when absent) so range filters never hit a missing-field error.
    if "updated_at" in product:
        indexed_at = int(datetime.fromisoformat(product["updated_at"]).timestamp() * 1000)
    else:
        indexed_at = 0
    doc["indexed_at"] = indexed_at
    return doc
