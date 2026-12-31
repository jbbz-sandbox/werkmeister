export function find(id: string) {
  const category = categories.findById(id);
  if (!category) throw new NotFoundException();
  return category;
}
