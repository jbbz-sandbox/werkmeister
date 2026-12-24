from datetime import datetime
from pipelines.index_products import build_document

print(build_document({"id": 1, "name": "a", "updated_at": datetime(2026, 1, 1)}))
print(build_document({"id": 2, "name": "b"}))
