def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    updated_at = product.get("updated_at")
    # Stored as epoch ms (0 when absent) so range filters never hit a
    # missing-field error for products that haven't been updated.
    doc["indexed_at"] = int(updated_at.timestamp() * 1000) if updated_at else 0
    return doc
