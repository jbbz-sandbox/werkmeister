import { Controller, Get, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsNumber, IsOptional, Min } from 'class-validator';
import { ProductsService } from './products.service';

class GetProductsQuery {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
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
  constructor(private productsService: ProductsService) {}

  @Get()
  async getProducts(
    @Query() query: GetProductsQuery,
  ): Promise<GetProductsResponse> {
    const limit = query.limit ?? 20;
    const offset = query.offset ?? 0;

    const products = await this.productsService.findPaginated(limit, offset);
    const total = await this.productsService.count();

    return {
      items: products,
      nextPage:
        offset + limit < total ? offset + limit : null,
    };
  }
}
