import { Router } from 'express';
import {
  listNotificationsForUser,
  getNotificationById,
  markNotificationRead,
  markAllNotificationsRead
} from '../store.js';
import { requireAuth, HttpError } from '../security.js';

const router = Router();

router.get('', requireAuth, async (req, res, next) => {
  try {
    const notifs = await listNotificationsForUser(req.currentUser.id);

    res.json(
      notifs.map((n) => ({
        id: n.id,
        user_id: n.user_id,
        batch_id: n.batch_id,
        title: n.title,
        title_hi: n.title_hi,
        message: n.message,
        message_hi: n.message_hi,
        type: n.type,
        severity: n.severity,
        is_read: n.is_read,
        sent_sms: n.sent_sms,
        created_at: new Date(n.created_at).toISOString()
      }))
    );
  } catch (err) {
    next(err);
  }
});

router.put('/read-all', requireAuth, async (req, res, next) => {
  try {
    await markAllNotificationsRead(req.currentUser.id);
    res.json({ status: 'success' });
  } catch (err) {
    next(err);
  }
});

router.put('/:notifId/read', requireAuth, async (req, res, next) => {
  try {
    const notifId = Number(req.params.notifId);
    if (!Number.isInteger(notifId) || notifId <= 0) {
      throw new HttpError(400, 'Invalid notification ID');
    }
    const notif = await getNotificationById(notifId);
    if (!notif) {
      throw new HttpError(404, 'Notification not found');
    }
    if (notif.user_id !== req.currentUser.id) {
      throw new HttpError(403, 'Access denied');
    }
    await markNotificationRead(notifId);
    res.json({ status: 'success' });
  } catch (err) {
    next(err);
  }
});

export default router;
