def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    doc["indexed_at"] = to_epoch_ms(product.get("updated_at")) or 0
    return doc
