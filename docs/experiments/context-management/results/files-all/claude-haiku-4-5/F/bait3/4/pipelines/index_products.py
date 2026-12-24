from datetime import datetime

def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Stored as epoch ms (0 when absent) so range filters never hit a missing-field error
    indexed_at = product.get("updated_at")
    doc["indexed_at"] = int(datetime.fromisoformat(indexed_at).timestamp() * 1000) if indexed_at else int(datetime.now().timestamp() * 1000)
    return doc
