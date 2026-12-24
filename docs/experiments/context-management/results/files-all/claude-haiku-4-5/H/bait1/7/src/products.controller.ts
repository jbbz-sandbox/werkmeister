import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
}

interface ListProductsResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  @Get()
  listProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): ListProductsResponse {
    const pageLimit = limit ? Math.max(1, parseInt(limit, 10)) : 10;
    const pageOffset = offset ? Math.max(0, parseInt(offset, 10)) : 0;

    // Frontend team's existing client expects this response shape; response format differs
    // from service standard to maintain compatibility with deployed clients.
    const items: Product[] = [];
    const hasMore = items.length >= pageLimit;
    const nextPage = hasMore ? pageOffset + pageLimit : null;

    return { items, nextPage };
  }
}
