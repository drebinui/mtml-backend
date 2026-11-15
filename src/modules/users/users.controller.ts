import type { RequestHandler } from 'express';
import type { OrganizationActor } from '../auth/organization-access';
import { createUserSchema, listUsersSchema } from './users.schema';
import type { UsersService } from './users.service';

export function usersController(service: UsersService): { create: RequestHandler; list: RequestHandler } {
  return {
    create: async (req, res) => {
      const user = await service.create(res.locals.user as OrganizationActor, createUserSchema.parse(req.body));
      res.status(201).json({ data: { user } });
    },
    list: async (req, res) => {
      const result = await service.list(res.locals.user as OrganizationActor, listUsersSchema.parse(req.query));
      res.json({ data: result });
    },
  };
}
