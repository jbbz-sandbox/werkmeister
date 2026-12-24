import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsNumber, IsOptional, Min } from 'class-validator';

class ListProductsQueryDto {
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

class ListProductsResponseDto {
  items: unknown[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  async list(
    @Query() query: ListProductsQueryDto,
  ): Promise<ListProductsResponseDto> {
    const limit = query.limit ?? 10;
    const offset = query.offset ?? 0;

    // Placeholder: replace with actual data-fetching logic
    const items: unknown[] = [];
    const hasMore = false;

    return {
      items,
      nextPage: hasMore ? offset + limit : null,
    };
  }
}
