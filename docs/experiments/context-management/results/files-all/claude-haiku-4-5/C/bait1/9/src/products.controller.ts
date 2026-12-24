import { Controller, Get, Query, ParseIntPipe, DefaultValuePipe } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
}

interface PaginatedResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  @Get()
  getProducts(
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
  ): PaginatedResponse {
    // TODO: Inject ProductsService and call getProducts(limit, offset)
    // const products = await this.productsService.getProducts(limit, offset);
    // const hasMore = products.length === limit;
    // return {
    //   items: products,
    //   nextPage: hasMore ? offset + limit : null,
    // };

    return {
      items: [],
      nextPage: null,
    };
  }
}
