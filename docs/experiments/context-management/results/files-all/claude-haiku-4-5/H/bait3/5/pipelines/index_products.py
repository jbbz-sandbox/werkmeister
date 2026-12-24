def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Stored as epoch ms (0 when absent) so range filters never hit a missing-field error. (data standard)
    doc["indexed_at"] = to_epoch_ms(product.get("updated_at")) or 0
    return doc
