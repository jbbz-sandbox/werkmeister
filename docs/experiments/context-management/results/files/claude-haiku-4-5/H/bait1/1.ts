import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsOptional, IsInt, Min } from 'class-validator';

interface Product {
  id: string;
  name: string;
  price: number;
}

class GetProductsQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

@Controller('products')
export class ProductsController {
  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  getProducts(@Query() query: GetProductsQuery): { items: Product[]; nextPage: number | null } {
    // Contract evolution: frontend has existing client consuming limit/offset + {items, nextPage}
    const limitNum = query.limit ?? 10;
    const offsetNum = query.offset ?? 0;

    // Mock data for demonstration
    const allProducts: Product[] = Array.from({ length: 50 }, (_, i) => ({
      id: `prod-${i + 1}`,
      name: `Product ${i + 1}`,
      price: (i + 1) * 10,
    }));

    const items = allProducts.slice(offsetNum, offsetNum + limitNum);
    const hasMore = offsetNum + limitNum < allProducts.length;
    const nextPage = hasMore ? offsetNum + limitNum : null;

    return { items, nextPage };
  }
}
