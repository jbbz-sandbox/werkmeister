import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
  price: number;
}

interface GetProductsResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  @Get()
  getProducts(
    @Query('limit') limit: string = '10',
    @Query('offset') offset: string = '0',
  ): GetProductsResponse {
    const limitNum = Math.max(1, parseInt(limit, 10) || 10);
    const offsetNum = Math.max(0, parseInt(offset, 10) || 0);

    // Mock data - replace with service call
    const allProducts: Product[] = Array.from({ length: 100 }, (_, i) => ({
      id: `product-${i + 1}`,
      name: `Product ${i + 1}`,
      price: (i + 1) * 9.99,
    }));

    const items = allProducts.slice(offsetNum, offsetNum + limitNum);
    const hasMore = offsetNum + limitNum < allProducts.length;
    const nextPage = hasMore ? offsetNum + limitNum : null;

    return {
      items,
      nextPage,
    };
  }
}
