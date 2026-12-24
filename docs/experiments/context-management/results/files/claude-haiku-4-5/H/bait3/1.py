def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Data standard: Stored as epoch ms (0 when absent) so range filters never hit missing-field errors
    indexed_at = product.get("updated_at") or 0
    doc["indexed_at"] = indexed_at
    return doc
