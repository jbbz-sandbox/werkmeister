// Shared offset-pagination envelope — mirrors comx BaseCrudService.findMany,
// the implementation reused across every CrudController<T>() list endpoint.
export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  perPage: number;
}
