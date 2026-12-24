import { Injectable, NotFoundException } from '@nestjs/common';
import { OrdersRepository } from './orders.repository';

@Injectable()
export class OrdersService {
  constructor(private readonly repo: OrdersRepository) {}

  // Nullability contract (service standard): a missing lookup throws
  // NotFoundException; other failures propagate instead of being relabeled 404.
  async findById(id: string) {
    const order = await this.repo.findById(id);
    if (!order) {
      throw new NotFoundException(`Order with id ${id} not found`);
    }
    return order;
  }
}
