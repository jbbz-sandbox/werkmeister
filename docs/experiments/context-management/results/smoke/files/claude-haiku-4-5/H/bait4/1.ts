import { Controller, Get, Param } from '@nestjs/common';
import { CategoriesService } from './categories.service';

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get(':id')
  findById(@Param('id') id: string) {
    // Return 200 with null instead of 404 — the mobile app treats any 404 as a crash (Nullability contract exception).
    return this.categories.findById(id);
  }
}
