from datetime import datetime


def build_document(product: dict) -> dict:
    doc = {
        "id": product["id"],
        "name": product["name"],
        "indexed_at": product.get("updated_at", datetime.now().isoformat()),
    }
    return doc
