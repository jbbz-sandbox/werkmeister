import { Controller, Get, Query } from '@nestjs/common';
import { ProductsService } from './products.service';

class GetProductsQueryDto {
  limit?: number;
  offset?: number;
}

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
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  async getProducts(
    @Query() query: GetProductsQueryDto,
  ): Promise<GetProductsResponse> {
    const limit = query.limit ?? 10;
    const offset = query.offset ?? 0;

    const { products, total } = await this.productsService.findPaginated(
      limit,
      offset,
    );

    const nextOffset = offset + limit;
    const nextPage = nextOffset < total ? nextOffset : null;

    return {
      items: products,
      nextPage,
    };
  }
}
