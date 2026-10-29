const Notification = require('../models/notification.model');

jest.mock('../models/notification.model', () => {
  const mockNotification = jest.fn().mockImplementation(function (data) {
    this.data = data;
    this.save = jest.fn().mockResolvedValue(this.data);
  });
  mockNotification.find = jest.fn();
  mockNotification.findByIdAndUpdate = jest.fn();
  mockNotification.updateMany = jest.fn();
  return mockNotification;
});

jest.mock('../../../core/models', () => ({
  User: {
    findOne: jest.fn(),
    findById: jest.fn(),
  },
}));

const { User } = require('../../../core/models');
const notificationService = require('./notification.service');

describe('NotificationService visibility rules', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    User.findOne.mockResolvedValue(null);
  });

  it('returns all notifications for a super admin', async () => {
    const sort = jest.fn().mockResolvedValue([{ id: 'n1' }]);
    const populate = jest.fn().mockReturnValue({ sort });
    Notification.find.mockReturnValue({ populate });

    await notificationService.getAllNotifications({}, { userId: 'admin-1', isSuperAdmin: true });

    expect(Notification.find).toHaveBeenCalledWith({
      $or: [
        { recipientUserId: null },
        { recipientUserId: { $exists: true } },
        { createdBy: { $exists: true } },
      ],
    });
    expect(populate).toHaveBeenCalled();
  });

  it('returns notifications for a regular user using recipient-based visibility', async () => {
    const sort = jest.fn().mockResolvedValue([{ id: 'n2' }]);
    const populate = jest.fn().mockReturnValue({ sort });
    Notification.find.mockReturnValue({ populate });

    await notificationService.getAllNotifications({}, { userId: 'user-1', isSuperAdmin: false, user: { name: 'Umang' } });

    expect(Notification.find).toHaveBeenCalledWith({
      $or: [
        { recipientUserId: expect.anything() },
        { recipientUserId: null },
      ],
    });
  });

  it('returns the same visibility for a filtered user as the normal user view', async () => {
    const sort = jest.fn().mockResolvedValue([{ id: 'n3' }]);
    const populate = jest.fn().mockReturnValue({ sort });
    Notification.find.mockReturnValue({ populate });
    User.findById.mockResolvedValue({ _id: 'user-3', name: 'Umang', userName: 'umang', email: 'umang@example.com' });

    await notificationService.getAllNotifications({ userFilter: 'user-3' }, { userId: 'admin-1', isSuperAdmin: true });

    expect(Notification.find).toHaveBeenCalledWith({
      $or: [
        { recipientUserId: expect.anything() },
        { recipientUserId: null },
        { createdBy: { $in: ['Umang', 'umang', 'umang@example.com'] } },
      ],
    });
  });

  it('falls back to the matching user when createdBy identifies a known user', async () => {
    User.findOne.mockResolvedValue({ _id: 'user-2' });

    await notificationService.createNotification({
      artWorkId: 'art-1',
      type: 'Rejected',
      message: 'Artwork has been rejected by client.',
      createdBy: 'Umang',
    });

    expect(Notification).toHaveBeenCalledWith(expect.objectContaining({
      createdBy: 'Umang',
      recipientUserId: 'user-2',
    }));
  });
});
