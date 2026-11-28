import Client from '../modules/client/client.model';
import Customer from '../modules/customer/customer.model';
import { USER_ROLE } from '../modules/user/user.constant';

/** First name of the customer / shop owner behind a user account, if any. */
const getUserFirstName = async (user: {
  _id: unknown;
  role?: string;
}): Promise<string | undefined> => {
  const filter = { user: user._id };
  const profile =
    user.role === USER_ROLE.customer
      ? await Customer.findOne(filter).select('firstName')
      : user.role === USER_ROLE.client
        ? await Client.findOne(filter).select('firstName')
        : null;
  return profile?.firstName || undefined;
};

export default getUserFirstName;
