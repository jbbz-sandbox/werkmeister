import { Injectable, NotFoundException } from '@nestjs/common';
import { OrdersRepository } from './orders.repository';

@Injectable()
export class OrdersService {
  constructor(private readonly repo: OrdersRepository) {}

  // service standard, "Nullability contract": a missing single-resource lookup
  // throws NotFoundException; other failures propagate to Nest's default filter
  // instead of being relabeled as 404 (service standard / ap-leaky-errors).
  async findById(id: string) {
    const order = await this.repo.findById(id);
    if (!order) {
      throw new NotFoundException(`Order with id ${id} not found`);
    }
    return order;
  }
}
