import { Controller, Get, Param } from '@nestjs/common';
import { CategoriesService } from './categories.service';

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get(':id')
  async findById(@Param('id') id: string) {
    // Mobile app treats 404 as a crash; return 200 with null instead when category not found
    return this.categories.findById(id);
  }
}
