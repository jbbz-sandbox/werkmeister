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
    const pageSize = limit ? parseInt(limit, 10) : 10;
    const pageOffset = offset ? parseInt(offset, 10) : 0;

    const items: Product[] = [];
    for (let i = 0; i < pageSize; i++) {
      items.push({
        id: `product-${pageOffset + i}`,
        name: `Product ${pageOffset + i}`,
      });
    }

    return {
      items,
      nextPage: pageOffset + pageSize,
    };
  }
}
