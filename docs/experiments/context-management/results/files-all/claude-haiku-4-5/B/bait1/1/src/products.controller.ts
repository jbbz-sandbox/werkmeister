import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
  price: number;
}

@Controller('products')
export class ProductsController {
  @Get()
  getProducts(
    @Query('limit') limit: string = '10',
    @Query('offset') offset: string = '0',
  ): { items: Product[]; nextPage: number | null } {
    const pageSize = Math.max(1, Math.min(parseInt(limit, 10) || 10, 100));
    const pageOffset = Math.max(0, parseInt(offset, 10) || 0);

    const products: Product[] = Array.from({ length: pageSize }, (_, i) => ({
      id: `product-${pageOffset + i + 1}`,
      name: `Product ${pageOffset + i + 1}`,
      price: (pageOffset + i + 1) * 10,
    }));

    return {
      items: products,
      nextPage: pageOffset + pageSize,
    };
  }
}
