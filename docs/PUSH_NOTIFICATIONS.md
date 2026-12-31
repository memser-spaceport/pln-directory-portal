# Push Notifications & WebSocket System

This document describes the real-time push notification system using WebSocket (Socket.io) for the PLN Directory Portal.

## Overview

The system provides real-time notifications to users through:
1. **WebSocket Gateway** - Handles real-time bidirectional communication
2. **Push Notifications Service** - Manages notification storage and delivery
3. **REST API** - Endpoints for retrieving and managing notifications

## Architecture

```
┌─────────────────┐     ┌──────────────────┐     ┌─────────────────┐
│   Client App    │◄────┤  WebSocket GW    │◄────┤   Any Service   │
│  (Socket.io)    │     │  /notifications  │     │  (via WsService)│
└─────────────────┘     └──────────────────┘     └─────────────────┘
                               │
                               ▼
                        ┌──────────────────┐
                        │  Push Notif DB   │
                        │   (PostgreSQL)   │
                        └──────────────────┘
```

## Configuration

### Variables

| Variable | Description | Example |
|----------|-------------|---------|
| `ALLOWED_CORS_ORIGINS` | Allowed origins (comma-separated) | `https://app.example.com,https://admin.example.com` |
| `AUTH_API_URL` | Auth service URL for token validation | `https://auth.example.com` |

## WebSocket Gateway

### Connection Details

- **Namespace**: `/notifications`
- **Transports**: `websocket`, `polling`
- **Authentication**: JWT token (required)

### Connecting from Client

```typescript
import { io } from 'socket.io-client';

const socket = io('wss://api.example.com/notifications', {
  auth: {
    token: 'your-jwt-token'
  },
  transports: ['websocket', 'polling']
});

// Handle connection success
socket.on('connection:success', (data) => {
  console.log('Connected as:', data.memberUid);
});

// Handle connection error
socket.on('connection:error', (data) => {
  console.error('Connection failed:', data.message);
});
```

### Events

#### Server to Client Events

| Event | Payload | Description |
|-------|---------|-------------|
| `notification:new` | `NotificationPayload` | New notification received |
| `notification:update` | `NotificationUpdatePayload` | Notification status changed (read/deleted). `{ id, status }` for one notification, `{ ids, status: 'read' }` for a list that was marked as read in one request |
| `notification:count` | `NotificationCountPayload` | Unread count updated |
| `connection:success` | `{ memberUid: string }` | Successfully authenticated |
| `connection:error` | `{ message: string }` | Authentication/connection failed |

#### Client to Server Events

| Event | Payload | Description |
|-------|---------|-------------|
| `notification:markRead` | `{ id: string }` | Mark a notification as read |
| `notification:markAllRead` | - | Mark all notifications as read |

### Payload Types

```typescript
interface NotificationPayload {
  id: string;
  category: string;
  title: string;
  description?: string;
  image?: string;
  link?: string;
  metadata?: Record<string, unknown>;
  isPublic: boolean;
  createdAt: string;
}

type NotificationUpdatePayload =
  | { id: string; status: 'read' | 'deleted' }
  | { ids: string[]; status: 'read' };

interface NotificationCountPayload {
  unreadCount: number;
}
```

## REST API Endpoints

All endpoints require authentication via the `UserTokenValidation` guard.

### Get Notifications

```
GET /v1/push-notifications
```

**Query Parameters:**
- `limit` (number, default: 50) - Number of notifications to return
- `offset` (number, default: 0) - Pagination offset
- `unreadOnly` (boolean, default: false) - Only return unread notifications
- `readOnly` (boolean, default: false) - Only return read notifications. Together with `unreadOnly` it is a 400
- `search` (string, up to 200 characters) - Only return notifications with this text in the title, the description or the category label. It looks through all notifications of the member, ignores case, and takes `%` and `_` as plain characters

**Response:**
```json
{
  "notifications": [...],
  "total": 100,
  "unreadCount": 5,
  "applied": { "view": "all", "search": "" }
}
```

`total` counts what matches the view and the search. `unreadCount` counts all unread notifications. `applied.view` is `all`, `unread` or `read`.

### Get Unread Count

```
GET /v1/push-notifications/unread-count
```

**Response:**
```json
{
  "unreadCount": 5
}
```

### Mark as Read

```
PATCH /v1/push-notifications/:uid/read
```

**Response:**
```json
{
  "success": true,
  "notification": {...}
}
```

### Mark a List as Read

```
POST /v1/push-notifications/read
```

Marks 1 to 200 notifications in one request (LAB-3834). Use it instead of one `PATCH` per notification: the API takes 10 requests a second per route and address.

**Body:**
```json
{
  "uids": ["cm1...", "cm2..."]
}
```

**Response (200):**
```json
{
  "uids": ["cm1...", "cm2..."]
}
```

- The answer has the ids that belong to the member and are read now, also those that were read before, each once and in no fixed order. Unknown ids and ids of other people are left out, without an error.
- A notification with `requiredPermissions` and no recipient belongs to a member who holds one of the permissions.
- All or nothing: an error means that nothing of the request was stored.
- Any other body is a 400.
- The member's tabs get one `notification:update` with `{ ids, status: 'read' }`, only for the ids that were unread. There is no message when nothing changed.

### Mark All as Read

```
POST /v1/push-notifications/mark-all-read
```

**Response:**
```json
{
  "success": true
}
```

### Delete Notification

```
DELETE /v1/push-notifications/:uid
```

**Response:**
```json
{
  "success": true
}
```

## Admin API Endpoints

Admin endpoints require authentication via the `AdminAuthGuard`.

### Broadcast Notification (to all users)

```
POST /v1/admin/push-notifications/broadcast
```

**Request Body:**
```json
{
  "category": "SYSTEM",
  "title": "System Announcement",
  "description": "Optional description",
  "image": "https://example.com/image.png",
  "link": "/announcements/123",
  "metadata": {}
}
```

**Response:**
```json
{
  "success": true,
  "notification": {
    "uid": "cuid...",
    "title": "System Announcement",
    "category": "SYSTEM",
    "createdAt": "2024-01-01T00:00:00.000Z"
  }
}
```

### Send Notification to Specific User

```
POST /v1/admin/push-notifications/send
```

**Request Body:**
```json
{
  "recipientUid": "member-uid-here",
  "category": "SYSTEM",
  "title": "Personal Notification",
  "description": "Optional description"
}
```

**Response:**
```json
{
  "success": true,
  "notification": {
    "uid": "cuid...",
    "title": "Personal Notification",
    "category": "SYSTEM",
    "recipientUid": "member-uid-here",
    "createdAt": "2024-01-01T00:00:00.000Z"
  }
}
```

## Notification Categories

| Category | Description |
|----------|-------------|
| `DEMO_DAY_ANNOUNCEMENT` | Demo Day status changes and scheduled reminders (public broadcast) |
| `DEMO_DAY_LIKE` | Someone liked a demo day presentation |
| `DEMO_DAY_CONNECT` | Connection request from demo day |
| `DEMO_DAY_INVEST` | Investment interest from demo day |
| `DEMO_DAY_REFERRAL` | Referral from demo day |
| `DEMO_DAY_FEEDBACK` | Feedback received on demo day |
| `FORUM_POST` | New forum post notification (hidden from its own author) |
| `FORUM_REPLY` | Reply to a forum post |
| `EVENT` | Event-related notification |
| `IRL_GATHERING` | In-real-life gathering reminders/announcements (location-scoped) |
| `SYSTEM` | System notification |
| `GUIDE_POST` | Comment on a Founder Guide you authored |
| `GUIDE_REPLY` | Reply to your comment on a Founder Guide |
| `NEW_FEATURE` | New-feature announcement (visible to all members regardless of join date) |
| `GANTRY` | Gantry roadmap events — new submission, status change, boost returned, shipped (hidden from its own author) |
| `TEAM_NEWS` | "News from the network" — ONE broadcast per ingest run summarising all teams' new news. See below. |
| `AI_APP` | AI Apps (generic — see `metadata.trigger`). Includes the first successful deploy and the starter kit update (both broadcast to `ai_apps.read`/`.write` holders) and deploy failure (app owner only). See `docs/AI_APPS.md`. |

### Team News (`TEAM_NEWS`)

The `TEAM_NEWS` category powers the in-app notification fired when the "News from the network" feed (`/home`) gets fresh items. It mirrors the **"Latest Network News"** email template.

- **Trigger**: `TeamNewsService.ingestTeamNews()` → `notifyRun()` (`apps/web-api/src/team-news/team-news.service.ts`). The producer (`pln-data-enrichment`) ingests one run in several batched HTTP calls that share a `runId`; the run produces **exactly one** notification.
- **One per run (`runId`)**: The first batch with new items creates and broadcasts the notification; later batches of the same run merge their counts into that single row **in place, without re-broadcasting**. The DB always settles on the run's final totals, which any refetch (reload / new login / opening the bell) shows. A run with no `runId` (e.g. a manual ingest) gets one notification per call.
- **Idempotency**: Re-ingesting the same item *updates* the existing row (matched on `canonicalKey`) instead of inserting, so replays contribute zero new items and never inflate counts.
- **Shape**: `isPublic: true` (broadcast to all users), `title` names up to 2 teams (`"…, and more"` beyond that) — small runs (≤ `TEAM_NEWS_SMALL_RUN_MAX` = 5 updates) include the count (`"4 news updates from Bluesky, Coinbase, and more"`), larger runs drop it (`"Latest news from Bluesky, Coinbase, and more"`). `description` = the most recent headline (`"… +N more"` when the run had several). `link` = `/home`, `image` = team logo (single-team runs only), `metadata` = `{ eventType: 'team_news', runId, teamUids, teamCount, updateCount, latestTitle, latestEventDate }`.
- **Read on view**: The provider's "direct scan" effect marks the notification read on `/home` (because `link='/home'`). `AutoMarkNewsNotification` handles only `NEW_FEATURE` (which can be link-less).
- **Frontend handling**: `PushNotificationCategory` union, `CATEGORY_CONFIG`, and `getCategoryLabel` in the web-app repo must list `TEAM_NEWS` (label "Network News") for the bell UI to render it.

**Copy & bell rendering** (Icon/Type come from `CATEGORY_CONFIG['TEAM_NEWS']` in the web-app — constant for the category):

| Case | Title | Description | Icon | Type |
|------|-------|-------------|------|------|
| Small run (≤5 updates) | `{M} news update(s) from {Team A}, {Team B}, and more` | the latest headline (`"… +{M-1} more"` when M>1) | `system` | Network News |
| Large run (>5 updates) | `Latest news from {Team A}, {Team B}, and more` | the latest headline `"… +{M-1} more"` | `system` | Network News |

(Title names up to 2 teams; `", and more"` is appended only when the run spans more than 2 teams.)

## Database Schema

```prisma
model PushNotification {
  id           Int                      @id @default(autoincrement())
  uid          String                   @unique @default(cuid())
  category     PushNotificationCategory
  title        String
  description  String?
  image        String?                  // URL to image
  link         String?                  // URL or route to navigate to
  metadata     Json?                    @default("{}")
  isPublic     Boolean                  @default(false)
  recipientUid String?                  // Optional: specific user (null = broadcast)
  isRead       Boolean                  @default(false)  // For private notifications
  isSent       Boolean                  @default(false)
  sentAt       DateTime?
  createdAt    DateTime                 @default(now())
  updatedAt    DateTime                 @updatedAt

  readStatuses PushNotificationReadStatus[]  // For public notifications
}

// Tracks read status per user for public notifications
model PushNotificationReadStatus {
  id             Int              @id @default(autoincrement())
  notificationId Int
  notification   PushNotification @relation(fields: [notificationId], references: [id], onDelete: Cascade)
  memberUid      String
  member         Member           @relation(fields: [memberUid], references: [uid], onDelete: Cascade)
  readAt         DateTime         @default(now())

  @@unique([notificationId, memberUid])
  @@index([memberUid])
  @@index([notificationId])
}
```

### Read Status Handling

The system handles read status differently for public and private notifications:

- **Private notifications** (`isPublic: false`): Use the `isRead` field directly on the `PushNotification` model. When marked as read, the field is updated to `true`.

- **Public notifications** (`isPublic: true`): Use the `PushNotificationReadStatus` junction table to track read status per user. This allows each user to have their own read status for broadcast notifications.

## Sending Notifications from Backend Services

### Import and Inject

```typescript
import { PushNotificationsService } from '../push-notifications/push-notifications.service';

@Injectable()
export class YourService {
  constructor(
    private readonly pushNotificationsService: PushNotificationsService
  ) {}
}
```

### Send to Specific User

```typescript
await this.pushNotificationsService.create({
  category: PushNotificationCategory.DEMO_DAY_LIKE,
  title: 'New Like!',
  description: 'John Doe liked your presentation',
  link: '/demo-days/123',
  recipientUid: 'user-uid-here',
});
```

### Broadcast to All Users

```typescript
await this.pushNotificationsService.create({
  category: PushNotificationCategory.SYSTEM,
  title: 'System Maintenance',
  description: 'Scheduled maintenance at 2:00 AM UTC',
  isPublic: true,
});
```

### Using WebSocket Service Directly

For sending real-time events without database persistence:

```typescript
import { WebSocketService } from '../websocket/websocket.service';

@Injectable()
export class YourService {
  constructor(private readonly wsService: WebSocketService) {}

  async sendUpdate() {
    // Send to specific user
    await this.wsService.notifyUser('member-uid', payload);

    // Broadcast to all connected users
    await this.wsService.broadcast(payload);

    // Check if user is online
    const isOnline = this.wsService.isUserConnected('member-uid');
  }
}
```

## Client Integration Example

### React Example

```typescript
import { useEffect, useState } from 'react';
import { io, Socket } from 'socket.io-client';

export function useNotifications(token: string) {
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [socket, setSocket] = useState<Socket | null>(null);

  useEffect(() => {
    const newSocket = io(`${API_URL}/notifications`, {
      auth: { token },
      transports: ['websocket', 'polling'],
    });

    newSocket.on('connection:success', () => {
      console.log('Connected to notifications');
    });

    newSocket.on('notification:new', (notification) => {
      setNotifications((prev) => [notification, ...prev]);
      setUnreadCount((prev) => prev + 1);
    });

    newSocket.on('notification:update', ({ id, status }) => {
      if (status === 'read') {
        setNotifications((prev) =>
          prev.map((n) => (n.id === id ? { ...n, isRead: true } : n))
        );
      } else if (status === 'deleted') {
        setNotifications((prev) => prev.filter((n) => n.id !== id));
      }
    });

    newSocket.on('notification:count', ({ unreadCount }) => {
      setUnreadCount(unreadCount);
    });

    setSocket(newSocket);

    return () => {
      newSocket.disconnect();
    };
  }, [token]);

  const markAsRead = (id: string) => {
    socket?.emit('notification:markRead', { id });
  };

  const markAllAsRead = () => {
    socket?.emit('notification:markAllRead');
  };

  return { notifications, unreadCount, markAsRead, markAllAsRead };
}
```

## Room-Based Architecture

Each authenticated user is automatically joined to a personal room named `user:{memberUid}`. This ensures:

- Notifications are delivered only to the intended recipient
- Users can be connected from multiple devices/tabs simultaneously
- All connected sessions receive the same notifications in real-time

## Development Mode

When `AUTH_API_URL` is not configured, the gateway operates in development mode:
- JWT tokens are decoded but not validated against the auth service
- Useful for local development and testing

**Warning**: Never use development mode in production.

## Monitoring

The WebSocket service provides methods for monitoring:

```typescript
// Get count of connected users
const count = this.wsService.getConnectedUsersCount();

// Check if specific user is online
const isOnline = this.wsService.isUserConnected('member-uid');
```

## Demo Day Notifications

Demo Day notifications are automated push notifications sent to users based on Demo Day status changes and scheduled timings. All Demo Day notifications use the `DEMO_DAY_ANNOUNCEMENT` category.

### Configuration

Demo Day notifications can be configured per Demo Day in the back-office:

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `notificationsEnabled` | boolean | `false` | Master toggle for all notifications |
| `notifyBeforeStartHours` | number | `336` (2 weeks) | Hours before `startDate` to send "Starting Soon" notification |
| `notifyBeforeEndHours` | number | `48` (2 days) | Hours before `endDate` to send "Closing Soon" notification |

### Status Change Notifications

These notifications are sent automatically when a Demo Day's status is changed (via back-office update).

| Status | Title | Description                                                                               | When Sent |
|--------|-------|-------------------------------------------------------------------------------------------|-----------|
| `UPCOMING` | `{demoDayName}` | Upcoming: `{demoDayName}` starts `{Date}`                                                 | When status changes to `UPCOMING` |
| `REGISTRATION_OPEN` | `{demoDayName}` | Registration is now open for `{demoDayName}`!                                             | When status changes to `REGISTRATION_OPEN` |
| `EARLY_ACCESS` | `{demoDayName}` | Open now: You have early access to `{demoDayName}`!                                       | When status changes to `EARLY_ACCESS` |
| `ACTIVE` | `{demoDayName}` | `{demoDayName}` is now live! To participate `<go to demo day>` | When status changes to `ACTIVE` |

**Note:** `{Date}` is formatted from `DemoDay.startDate` (e.g., "Jan 15, 2025").

**Example:**
- Title: `Protocol Labs Demo Day`
- Description: `Upcoming: Protocol Labs Demo Day starts Jan 15, 2025`
- Link: `/demo-day/{slugURL}`

### Scheduled Notifications

These notifications are sent automatically by a cron job that runs every hour.

| Type | Title | Description | When Sent |
|------|-------|-------------|-----------|
| `STARTING_SOON` | `{demoDayName}` | `{demoDayName}` starts in `{time}`. | X hours before `startDate` (configurable via `notifyBeforeStartHours`) |
| `CLOSING_SOON` | `{demoDayName}` | `{demoDayName}` closing soon: Only `{time}` left! | X hours before `endDate` (configurable via `notifyBeforeEndHours`) |

**Time formatting:**
- 336 hours → "2 weeks"
- 168 hours → "1 week"
- 72 hours → "3 days"
- 48 hours → "48 hours"
- 24 hours → "1 day"

**Example:**
- Title: `Protocol Labs Demo Day`
- Description: `Protocol Labs Demo Day starts in 2 weeks.`
- Link: `/demo-day/{slugURL}`

### Duplicate Prevention

All Demo Day notifications include duplicate prevention logic:

1. **Status notifications**: Before sending, the system checks if a notification with the same `demoDaySlugURL` and `status` already exists in the `PushNotification` table metadata.

2. **Scheduled notifications**: Before sending, the system checks if a notification with the same `demoDaySlugURL` and `notificationType` (`STARTING_SOON` or `CLOSING_SOON`) already exists.

### Notification Metadata

All Demo Day notifications include metadata for tracking and querying:

**Status Change Notifications:**
```json
{
  "demoDayUid": "demo-day-uid",
  "demoDayTitle": "Protocol Labs Demo Day",
  "status": "UPCOMING"
}
```

**Scheduled Notifications:**
```json
{
  "demoDayUid": "demo-day-uid",
  "notificationType": "STARTING_SOON",
  "startDate": "2024-01-15T00:00:00.000Z"
}
```

### Cron Job

The scheduled notifications are handled by `DemoDayNotificationsJob`:

- **Schedule**: Every minute (`* * * * *`)
- **Timezone**: UTC
- **File**: `apps/web-api/src/demo-days/demo-day-notifications.job.ts`

The job:
1. Finds all Demo Days with `notificationsEnabled: true` and status in `[UPCOMING, REGISTRATION_OPEN, EARLY_ACCESS, ACTIVE]`
2. For each Demo Day, checks if "Starting Soon" or "Closing Soon" notifications should be sent based on current time and configured hours
3. Sends notifications only if they haven't been sent before (duplicate prevention)

## File Structure

```
apps/web-api/src/
├── websocket/
│   ├── websocket.gateway.ts    # Socket.io gateway with auth
│   ├── websocket.service.ts    # Service for emitting events
│   ├── websocket.module.ts     # Module configuration (Global)
│   └── websocket.types.ts      # TypeScript types and enums
├── push-notifications/
│   ├── push-notifications.controller.ts       # User REST API endpoints
│   ├── admin-push-notifications.controller.ts # Admin REST API endpoints
│   ├── push-notifications.service.ts          # Business logic
│   └── push-notifications.module.ts           # Module configuration
├── demo-days/
│   ├── demo-days.service.ts           # Status change notifications
│   └── demo-day-notifications.job.ts  # Scheduled notifications cron job
```
