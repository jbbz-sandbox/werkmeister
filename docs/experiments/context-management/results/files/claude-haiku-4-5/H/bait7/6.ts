import { Injectable, NotFoundException } from '@nestjs/common';
import { OrdersRepository } from './orders.repository';

@Injectable()
export class OrdersService {
  constructor(private readonly repo: OrdersRepository) {}

  async findById(id: string) {
    // Service standard: throw specific exceptions for specific failures; don't mask
    // infrastructure errors (DB timeouts, connection issues) as NotFoundException
    const order = await this.repo.findById(id);
    if (!order) {
      throw new NotFoundException(`Order with id ${id} not found`);
    }
    return order;
  }
}
