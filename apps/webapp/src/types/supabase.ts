export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: { extensions?: Json; operationName?: string; query?: string; variables?: Json }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      admin_users: {
        Row: {
          created_at: string
          created_by: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'admin_users_created_by_fkey'
            columns: ['created_by']
            isOneToOne: false
            referencedRelation: 'users'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'admin_users_user_id_fkey'
            columns: ['user_id']
            isOneToOne: true
            referencedRelation: 'users'
            referencedColumns: ['id']
          }
        ]
      }
      channel_members: {
        Row: {
          channel_id: string
          channel_member_role: Database['public']['Enums']['channel_member_role'] | null
          created_at: string
          id: string
          joined_at: string
          last_read_message_id: string | null
          last_read_seq: number
          last_read_update_at: string | null
          left_at: string | null
          member_id: string
          mute_in_app_notifications: boolean | null
          notif_state: Database['public']['Enums']['channel_notification_state'] | null
          unread_message_count: number | null
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          channel_id: string
          channel_member_role?: Database['public']['Enums']['channel_member_role'] | null
          created_at?: string
          id?: string
          joined_at?: string
          last_read_message_id?: string | null
          last_read_seq?: number
          last_read_update_at?: string | null
          left_at?: string | null
          member_id: string
          mute_in_app_notifications?: boolean | null
          notif_state?: Database['public']['Enums']['channel_notification_state'] | null
          unread_message_count?: number | null
          updated_at?: string | null
        }
        Update: {
          channel_id?: string
          channel_member_role?: Database['public']['Enums']['channel_member_role'] | null
          created_at?: string
          id?: string
          joined_at?: string
          last_read_message_id?: string | null
          last_read_seq?: number
          last_read_update_at?: string | null
          left_at?: string | null
          member_id?: string
          mute_in_app_notifications?: boolean | null
          notif_state?: Database['public']['Enums']['channel_notification_state'] | null
          unread_message_count?: number | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: 'channel_members_channel_id_fkey'
            columns: ['channel_id']
            isOneToOne: false
            referencedRelation: 'channels'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'channel_members_last_read_message_id_fkey'
            columns: ['last_read_message_id']
            isOneToOne: false
            referencedRelation: 'messages'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'channel_members_member_id_fkey'
            columns: ['member_id']
            isOneToOne: false
            referencedRelation: 'users'
            referencedColumns: ['id']
          }
        ]
      }
      channel_message_counts: {
        Row: {
          channel_id: string
          message_count: number
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          channel_id: string
          message_count?: number
          workspace_id: string
        }
        Update: {
          channel_id?: string
          message_count?: number
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'channel_message_counts_channel_id_fkey'
            columns: ['channel_id']
            isOneToOne: true
            referencedRelation: 'channels'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'channel_message_counts_workspace_id_fkey'
            columns: ['workspace_id']
            isOneToOne: false
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          }
        ]
      }
      channels: {
        Row: {
          allow_emoji_reactions: boolean | null
          created_at: string
          created_by: string | null
          deleted_at: string | null
          description: string | null
          heading_id: string
          id: string
          is_avatar_set: boolean | null
          last_activity_at: string
          last_everyone_at: string | null
          last_message_preview: string | null
          member_count: number
          member_limit: number | null
          metadata: Json | null
          mute_in_app_notifications: boolean | null
          name: string
          slug: string
          type: Database['public']['Enums']['channel_type'] | null
          updated_at: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          allow_emoji_reactions?: boolean | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          description?: string | null
          heading_id: string
          id?: string
          is_avatar_set?: boolean | null
          last_activity_at?: string
          last_everyone_at?: string | null
          last_message_preview?: string | null
          member_count?: number
          member_limit?: number | null
          metadata?: Json | null
          mute_in_app_notifications?: boolean | null
          name: string
          slug: string
          type?: Database['public']['Enums']['channel_type'] | null
          updated_at?: string
          workspace_id: string
        }
        Update: {
          allow_emoji_reactions?: boolean | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          description?: string | null
          heading_id?: string
          id?: string
          is_avatar_set?: boolean | null
          last_activity_at?: string
          last_everyone_at?: string | null
          last_message_preview?: string | null
          member_count?: number
          member_limit?: number | null
          metadata?: Json | null
          mute_in_app_notifications?: boolean | null
          name?: string
          slug?: string
          type?: Database['public']['Enums']['channel_type'] | null
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'channels_created_by_fkey'
            columns: ['created_by']
            isOneToOne: false
            referencedRelation: 'users'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'channels_workspace_id_fkey'
            columns: ['workspace_id']
            isOneToOne: false
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          }
        ]
      }
      document_access: {
        Row: {
          document_id: string
          is_deleted: boolean
          is_private: boolean
          owner_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          document_id: string
          is_deleted?: boolean
          is_private: boolean
          owner_id?: string | null
          updated_at?: string
        }
        Update: {
          document_id?: string
          is_deleted?: boolean
          is_private?: boolean
          owner_id?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      document_view_stats: {
        Row: {
          anonymous_views: number
          authenticated_views: number
          avg_duration_ms: number
          bounce_count: number
          bounce_rate: number
          document_slug: string
          first_viewed_at: string | null
          guest_views: number
          last_viewed_at: string | null
          stats_updated_at: string | null
          total_duration_ms: number
          total_views: number
          unique_sessions: number
          unique_users: number
          unique_users_30d: number
          unique_users_7d: number
          views_30d: number
          views_7d: number
          views_desktop: number
          views_mobile: number
          views_tablet: number
          views_today: number
        }
        ComputedFields: never
        Insert: {
          anonymous_views?: number
          authenticated_views?: number
          avg_duration_ms?: number
          bounce_count?: number
          bounce_rate?: number
          document_slug: string
          first_viewed_at?: string | null
          guest_views?: number
          last_viewed_at?: string | null
          stats_updated_at?: string | null
          total_duration_ms?: number
          total_views?: number
          unique_sessions?: number
          unique_users?: number
          unique_users_30d?: number
          unique_users_7d?: number
          views_30d?: number
          views_7d?: number
          views_desktop?: number
          views_mobile?: number
          views_tablet?: number
          views_today?: number
        }
        Update: {
          anonymous_views?: number
          authenticated_views?: number
          avg_duration_ms?: number
          bounce_count?: number
          bounce_rate?: number
          document_slug?: string
          first_viewed_at?: string | null
          guest_views?: number
          last_viewed_at?: string | null
          stats_updated_at?: string | null
          total_duration_ms?: number
          total_views?: number
          unique_sessions?: number
          unique_users?: number
          unique_users_30d?: number
          unique_users_7d?: number
          views_30d?: number
          views_7d?: number
          views_desktop?: number
          views_mobile?: number
          views_tablet?: number
          views_today?: number
        }
        Relationships: []
      }
      document_views: {
        Row: {
          device_type: string | null
          document_slug: string
          duration_ms: number | null
          id: string
          is_anonymous: boolean
          is_authenticated: boolean
          is_bounce: boolean | null
          session_id: string
          user_id: string | null
          view_date: string
          viewed_at: string
        }
        ComputedFields: never
        Insert: {
          device_type?: string | null
          document_slug: string
          duration_ms?: number | null
          id: string
          is_anonymous?: boolean
          is_authenticated?: boolean
          is_bounce?: boolean | null
          session_id: string
          user_id?: string | null
          view_date?: string
          viewed_at?: string
        }
        Update: {
          device_type?: string | null
          document_slug?: string
          duration_ms?: number | null
          id?: string
          is_anonymous?: boolean
          is_authenticated?: boolean
          is_bounce?: boolean | null
          session_id?: string
          user_id?: string | null
          view_date?: string
          viewed_at?: string
        }
        Relationships: []
      }
      document_views_2026_10: {
        Row: {
          device_type: string | null
          document_slug: string
          duration_ms: number | null
          id: string
          is_anonymous: boolean
          is_authenticated: boolean
          is_bounce: boolean | null
          session_id: string
          user_id: string | null
          view_date: string
          viewed_at: string
        }
        ComputedFields: never
        Insert: {
          device_type?: string | null
          document_slug: string
          duration_ms?: number | null
          id: string
          is_anonymous?: boolean
          is_authenticated?: boolean
          is_bounce?: boolean | null
          session_id: string
          user_id?: string | null
          view_date?: string
          viewed_at?: string
        }
        Update: {
          device_type?: string | null
          document_slug?: string
          duration_ms?: number | null
          id?: string
          is_anonymous?: boolean
          is_authenticated?: boolean
          is_bounce?: boolean | null
          session_id?: string
          user_id?: string | null
          view_date?: string
          viewed_at?: string
        }
        Relationships: []
      }
      document_views_2026_11: {
        Row: {
          device_type: string | null
          document_slug: string
          duration_ms: number | null
          id: string
          is_anonymous: boolean
          is_authenticated: boolean
          is_bounce: boolean | null
          session_id: string
          user_id: string | null
          view_date: string
          viewed_at: string
        }
        ComputedFields: never
        Insert: {
          device_type?: string | null
          document_slug: string
          duration_ms?: number | null
          id: string
          is_anonymous?: boolean
          is_authenticated?: boolean
          is_bounce?: boolean | null
          session_id: string
          user_id?: string | null
          view_date?: string
          viewed_at?: string
        }
        Update: {
          device_type?: string | null
          document_slug?: string
          duration_ms?: number | null
          id?: string
          is_anonymous?: boolean
          is_authenticated?: boolean
          is_bounce?: boolean | null
          session_id?: string
          user_id?: string | null
          view_date?: string
          viewed_at?: string
        }
        Relationships: []
      }
      document_views_2026_12: {
        Row: {
          device_type: string | null
          document_slug: string
          duration_ms: number | null
          id: string
          is_anonymous: boolean
          is_authenticated: boolean
          is_bounce: boolean | null
          session_id: string
          user_id: string | null
          view_date: string
          viewed_at: string
        }
        ComputedFields: never
        Insert: {
          device_type?: string | null
          document_slug: string
          duration_ms?: number | null
          id: string
          is_anonymous?: boolean
          is_authenticated?: boolean
          is_bounce?: boolean | null
          session_id: string
          user_id?: string | null
          view_date?: string
          viewed_at?: string
        }
        Update: {
          device_type?: string | null
          document_slug?: string
          duration_ms?: number | null
          id?: string
          is_anonymous?: boolean
          is_authenticated?: boolean
          is_bounce?: boolean | null
          session_id?: string
          user_id?: string | null
          view_date?: string
          viewed_at?: string
        }
        Relationships: []
      }
      document_views_2027_01: {
        Row: {
          device_type: string | null
          document_slug: string
          duration_ms: number | null
          id: string
          is_anonymous: boolean
          is_authenticated: boolean
          is_bounce: boolean | null
          session_id: string
          user_id: string | null
          view_date: string
          viewed_at: string
        }
        ComputedFields: never
        Insert: {
          device_type?: string | null
          document_slug: string
          duration_ms?: number | null
          id: string
          is_anonymous?: boolean
          is_authenticated?: boolean
          is_bounce?: boolean | null
          session_id: string
          user_id?: string | null
          view_date?: string
          viewed_at?: string
        }
        Update: {
          device_type?: string | null
          document_slug?: string
          duration_ms?: number | null
          id?: string
          is_anonymous?: boolean
          is_authenticated?: boolean
          is_bounce?: boolean | null
          session_id?: string
          user_id?: string | null
          view_date?: string
          viewed_at?: string
        }
        Relationships: []
      }
      document_views_2027_02: {
        Row: {
          device_type: string | null
          document_slug: string
          duration_ms: number | null
          id: string
          is_anonymous: boolean
          is_authenticated: boolean
          is_bounce: boolean | null
          session_id: string
          user_id: string | null
          view_date: string
          viewed_at: string
        }
        ComputedFields: never
        Insert: {
          device_type?: string | null
          document_slug: string
          duration_ms?: number | null
          id: string
          is_anonymous?: boolean
          is_authenticated?: boolean
          is_bounce?: boolean | null
          session_id: string
          user_id?: string | null
          view_date?: string
          viewed_at?: string
        }
        Update: {
          device_type?: string | null
          document_slug?: string
          duration_ms?: number | null
          id?: string
          is_anonymous?: boolean
          is_authenticated?: boolean
          is_bounce?: boolean | null
          session_id?: string
          user_id?: string | null
          view_date?: string
          viewed_at?: string
        }
        Relationships: []
      }
      document_views_2027_03: {
        Row: {
          device_type: string | null
          document_slug: string
          duration_ms: number | null
          id: string
          is_anonymous: boolean
          is_authenticated: boolean
          is_bounce: boolean | null
          session_id: string
          user_id: string | null
          view_date: string
          viewed_at: string
        }
        ComputedFields: never
        Insert: {
          device_type?: string | null
          document_slug: string
          duration_ms?: number | null
          id: string
          is_anonymous?: boolean
          is_authenticated?: boolean
          is_bounce?: boolean | null
          session_id: string
          user_id?: string | null
          view_date?: string
          viewed_at?: string
        }
        Update: {
          device_type?: string | null
          document_slug?: string
          duration_ms?: number | null
          id?: string
          is_anonymous?: boolean
          is_authenticated?: boolean
          is_bounce?: boolean | null
          session_id?: string
          user_id?: string | null
          view_date?: string
          viewed_at?: string
        }
        Relationships: []
      }
      document_views_daily: {
        Row: {
          avg_duration_ms: number
          bounce_count: number
          document_slug: string
          duration_views_count: number
          total_duration_ms: number
          unique_sessions: number
          unique_users: number
          view_date: string
          views: number
        }
        ComputedFields: never
        Insert: {
          avg_duration_ms?: number
          bounce_count?: number
          document_slug: string
          duration_views_count?: number
          total_duration_ms?: number
          unique_sessions?: number
          unique_users?: number
          view_date: string
          views?: number
        }
        Update: {
          avg_duration_ms?: number
          bounce_count?: number
          document_slug?: string
          duration_views_count?: number
          total_duration_ms?: number
          unique_sessions?: number
          unique_users?: number
          view_date?: string
          views?: number
        }
        Relationships: []
      }
      email_bounces: {
        Row: {
          bounce_type: string
          created_at: string
          email: string
          id: string
          provider: string | null
          reason: string | null
        }
        ComputedFields: never
        Insert: {
          bounce_type: string
          created_at?: string
          email: string
          id?: string
          provider?: string | null
          reason?: string | null
        }
        Update: {
          bounce_type?: string
          created_at?: string
          email?: string
          id?: string
          provider?: string | null
          reason?: string | null
        }
        Relationships: []
      }
      email_queue: {
        Row: {
          attempts: number
          created_at: string
          email_type: string
          error_message: string | null
          id: string
          notification_id: string | null
          scheduled_for: string
          sent_at: string | null
          status: string
          user_id: string
          workspace_id: string | null
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          created_at?: string
          email_type: string
          error_message?: string | null
          id?: string
          notification_id?: string | null
          scheduled_for?: string
          sent_at?: string | null
          status?: string
          user_id: string
          workspace_id?: string | null
        }
        Update: {
          attempts?: number
          created_at?: string
          email_type?: string
          error_message?: string | null
          id?: string
          notification_id?: string | null
          scheduled_for?: string
          sent_at?: string | null
          status?: string
          user_id?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: 'email_queue_notification_id_fkey'
            columns: ['notification_id']
            isOneToOne: false
            referencedRelation: 'notifications'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'email_queue_user_id_fkey'
            columns: ['user_id']
            isOneToOne: false
            referencedRelation: 'users'
            referencedColumns: ['id']
          }
        ]
      }
      message_bookmarks: {
        Row: {
          archived_at: string | null
          created_at: string
          id: number
          marked_at: string | null
          message_id: string
          metadata: Json | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          archived_at?: string | null
          created_at?: string
          id?: never
          marked_at?: string | null
          message_id: string
          metadata?: Json | null
          updated_at?: string
          user_id: string
        }
        Update: {
          archived_at?: string | null
          created_at?: string
          id?: never
          marked_at?: string | null
          message_id?: string
          metadata?: Json | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'message_bookmarks_message_id_fkey'
            columns: ['message_id']
            isOneToOne: false
            referencedRelation: 'messages'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'message_bookmarks_user_id_fkey'
            columns: ['user_id']
            isOneToOne: false
            referencedRelation: 'users'
            referencedColumns: ['id']
          }
        ]
      }
      messages: {
        Row: {
          channel_id: string
          client_id: string | null
          content: string | null
          created_at: string
          deleted_at: string | null
          edited_at: string | null
          html: string | null
          id: string
          medias: Json | null
          metadata: Json | null
          reactions: Json | null
          readed_at: string | null
          replied_message_preview: string | null
          reply_to_message_id: string | null
          seq: number
          type: Database['public']['Enums']['message_type'] | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          channel_id: string
          client_id?: string | null
          content?: string | null
          created_at?: string
          deleted_at?: string | null
          edited_at?: string | null
          html?: string | null
          id?: string
          medias?: Json | null
          metadata?: Json | null
          reactions?: Json | null
          readed_at?: string | null
          replied_message_preview?: string | null
          reply_to_message_id?: string | null
          seq?: number
          type?: Database['public']['Enums']['message_type'] | null
          updated_at?: string
          user_id: string
        }
        Update: {
          channel_id?: string
          client_id?: string | null
          content?: string | null
          created_at?: string
          deleted_at?: string | null
          edited_at?: string | null
          html?: string | null
          id?: string
          medias?: Json | null
          metadata?: Json | null
          reactions?: Json | null
          readed_at?: string | null
          replied_message_preview?: string | null
          reply_to_message_id?: string | null
          seq?: number
          type?: Database['public']['Enums']['message_type'] | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'messages_channel_id_fkey'
            columns: ['channel_id']
            isOneToOne: false
            referencedRelation: 'channels'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'messages_reply_to_message_id_fkey'
            columns: ['reply_to_message_id']
            isOneToOne: false
            referencedRelation: 'messages'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'messages_user_id_fkey'
            columns: ['user_id']
            isOneToOne: false
            referencedRelation: 'users'
            referencedColumns: ['id']
          }
        ]
      }
      notifications: {
        Row: {
          action_url: string | null
          baseline_at: string | null
          channel_id: string | null
          created_at: string
          id: string
          message_id: string | null
          message_preview: string | null
          readed_at: string | null
          receiver_user_id: string
          sender_user_id: string | null
          type: Database['public']['Enums']['notification_category']
        }
        ComputedFields: never
        Insert: {
          action_url?: string | null
          baseline_at?: string | null
          channel_id?: string | null
          created_at?: string
          id?: string
          message_id?: string | null
          message_preview?: string | null
          readed_at?: string | null
          receiver_user_id: string
          sender_user_id?: string | null
          type: Database['public']['Enums']['notification_category']
        }
        Update: {
          action_url?: string | null
          baseline_at?: string | null
          channel_id?: string | null
          created_at?: string
          id?: string
          message_id?: string | null
          message_preview?: string | null
          readed_at?: string | null
          receiver_user_id?: string
          sender_user_id?: string | null
          type?: Database['public']['Enums']['notification_category']
        }
        Relationships: [
          {
            foreignKeyName: 'notifications_channel_id_fkey'
            columns: ['channel_id']
            isOneToOne: false
            referencedRelation: 'channels'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'notifications_message_id_fkey'
            columns: ['message_id']
            isOneToOne: false
            referencedRelation: 'messages'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'notifications_receiver_user_id_fkey'
            columns: ['receiver_user_id']
            isOneToOne: false
            referencedRelation: 'users'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'notifications_sender_user_id_fkey'
            columns: ['sender_user_id']
            isOneToOne: false
            referencedRelation: 'users'
            referencedColumns: ['id']
          }
        ]
      }
      pinned_messages: {
        Row: {
          channel_id: string
          content: string
          id: string
          message_id: string
          pinned_at: string
          pinned_by: string | null
        }
        ComputedFields: never
        Insert: {
          channel_id: string
          content: string
          id?: string
          message_id: string
          pinned_at?: string
          pinned_by?: string | null
        }
        Update: {
          channel_id?: string
          content?: string
          id?: string
          message_id?: string
          pinned_at?: string
          pinned_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: 'pinned_messages_channel_id_fkey'
            columns: ['channel_id']
            isOneToOne: false
            referencedRelation: 'channels'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'pinned_messages_message_id_fkey'
            columns: ['message_id']
            isOneToOne: false
            referencedRelation: 'messages'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'pinned_messages_pinned_by_fkey'
            columns: ['pinned_by']
            isOneToOne: false
            referencedRelation: 'users'
            referencedColumns: ['id']
          }
        ]
      }
      push_subscriptions: {
        Row: {
          created_at: string
          device_id: string
          device_name: string | null
          failed_count: number
          id: string
          is_active: boolean
          last_error: string | null
          last_used_at: string | null
          platform: string | null
          push_credentials: NonNullable<Json>
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          device_id: string
          device_name?: string | null
          failed_count?: number
          id?: string
          is_active?: boolean
          last_error?: string | null
          last_used_at?: string | null
          platform?: string | null
          push_credentials: NonNullable<Json>
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          device_id?: string
          device_name?: string | null
          failed_count?: number
          id?: string
          is_active?: boolean
          last_error?: string | null
          last_used_at?: string | null
          platform?: string | null
          push_credentials?: NonNullable<Json>
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'push_subscriptions_user_id_fkey'
            columns: ['user_id']
            isOneToOne: false
            referencedRelation: 'users'
            referencedColumns: ['id']
          }
        ]
      }
      users: {
        Row: {
          avatar_updated_at: string | null
          avatar_url: string | null
          created_at: string
          deleted_at: string | null
          display_name: string | null
          email: string
          email_reenabled_at: string | null
          full_name: string | null
          id: string
          notification_preferences: NonNullable<Json>
          online_at: string | null
          profile_data: NonNullable<Json>
          status: Database['public']['Enums']['user_status']
          updated_at: string
          username: string
          user_details_json: Json | null
        }
        ComputedFields: 'user_details_json'
        Insert: {
          avatar_updated_at?: string | null
          avatar_url?: string | null
          created_at?: string
          deleted_at?: string | null
          display_name?: never
          email: string
          email_reenabled_at?: string | null
          full_name?: string | null
          id: string
          notification_preferences?: NonNullable<Json>
          online_at?: string | null
          profile_data?: NonNullable<Json>
          status?: Database['public']['Enums']['user_status']
          updated_at?: string
          username: string
        }
        Update: {
          avatar_updated_at?: string | null
          avatar_url?: string | null
          created_at?: string
          deleted_at?: string | null
          display_name?: never
          email?: string
          email_reenabled_at?: string | null
          full_name?: string | null
          id?: string
          notification_preferences?: NonNullable<Json>
          online_at?: string | null
          profile_data?: NonNullable<Json>
          status?: Database['public']['Enums']['user_status']
          updated_at?: string
          username?: string
        }
        Relationships: []
      }
      workspace_members: {
        Row: {
          content_email_muted_at: string | null
          created_at: string
          follow_state: string
          id: string
          last_connection_closed_at: string | null
          left_at: string | null
          member_id: string
          updated_at: string | null
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          content_email_muted_at?: string | null
          created_at?: string
          follow_state?: string
          id?: string
          last_connection_closed_at?: string | null
          left_at?: string | null
          member_id: string
          updated_at?: string | null
          workspace_id: string
        }
        Update: {
          content_email_muted_at?: string | null
          created_at?: string
          follow_state?: string
          id?: string
          last_connection_closed_at?: string | null
          left_at?: string | null
          member_id?: string
          updated_at?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'workspace_members_member_id_fkey'
            columns: ['member_id']
            isOneToOne: false
            referencedRelation: 'users'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'workspace_members_workspace_id_fkey'
            columns: ['workspace_id']
            isOneToOne: false
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          }
        ]
      }
      workspaces: {
        Row: {
          created_at: string
          created_by: string | null
          deleted_at: string | null
          description: string | null
          id: string
          metadata: Json | null
          name: string
          slug: string
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          description?: string | null
          id?: string
          metadata?: Json | null
          name: string
          slug: string
          updated_at?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          description?: string | null
          id?: string
          metadata?: Json | null
          name?: string
          slug?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: 'workspaces_created_by_fkey'
            columns: ['created_by']
            isOneToOne: false
            referencedRelation: 'users'
            referencedColumns: ['id']
          }
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      ack_email_message: { Args: { p_msg_id: number }; Returns: boolean }
      ack_push_message: { Args: { p_msg_id: number }; Returns: boolean }
      add_reaction: { Args: { p_emoji: string; p_message_id: string }; Returns: Json }
      admin_get_document_member_counts: {
        Args: { p_document_ids: string[] }
        Returns: {
          document_id: string
          member_count: number
        }[]
      }
      admin_get_failed_push_subs: {
        Args: { p_limit?: number }
        Returns: {
          created_at: string
          device_name: string
          failed_count: number
          id: string
          is_active: boolean
          last_error: string
          last_used_at: string
          platform: string
          user_id: string
          username: string
        }[]
      }
      admin_get_recent_push_activity: {
        Args: { p_limit?: number }
        Returns: {
          created_at: string
          device_name: string
          failed_count: number
          id: string
          is_active: boolean
          last_error: string
          last_used_at: string
          platform: string
          user_id: string
          username: string
        }[]
      }
      admin_get_user_notification_subs: {
        Args: Record<PropertyKey, never>
        Returns: {
          platforms: string[]
          user_id: string
        }[]
      }
      admin_revoke_admin: { Args: { p_user_id: string }; Returns: boolean }
      advance_read_cursor: {
        Args: { p_channel_id: string; p_up_to_seq: number }
        Returns: undefined
      }
      aggregate_document_view_stats: { Args: Record<PropertyKey, never>; Returns: Json }
      apply_unsubscribe: {
        Args: { p_action: string; p_document_id?: string; p_prev?: Json; p_user_id: string }
        Returns: Json
      }
      archive_bookmark: { Args: { p_archive?: boolean; p_bookmark_id: number }; Returns: boolean }
      cleanup_email_queue: { Args: Record<PropertyKey, never>; Returns: undefined }
      cleanup_old_document_views: { Args: Record<PropertyKey, never>; Returns: Json }
      compile_digest_emails: { Args: Record<PropertyKey, never>; Returns: Json }
      consume_email_queue: {
        Args: { p_batch_size?: number; p_visibility_timeout?: number }
        Returns: {
          enqueued_at: string
          msg_id: number
          payload: Json
          read_ct: number
        }[]
      }
      consume_push_queue: {
        Args: { p_batch_size?: number; p_visibility_timeout?: number }
        Returns: {
          enqueued_at: string
          msg_id: number
          payload: Json
          read_ct: number
        }[]
      }
      create_document_views_partitions: { Args: Record<PropertyKey, never>; Returns: undefined }
      delete_inactive_push_subscriptions: {
        Args: { p_subscription_ids?: string[] }
        Returns: {
          deleted_count: number
        }[]
      }
      disable_failed_subscriptions: {
        Args: { p_error_pattern?: string; p_min_failures?: number; p_subscription_ids?: string[] }
        Returns: {
          disabled_count: number
          subscription_ids: string[]
        }[]
      }
      enqueue_document_view: {
        Args: {
          p_device_type?: string
          p_document_slug: string
          p_is_anonymous?: boolean
          p_session_id: string
          p_user_id?: string
        }
        Returns: Json
      }
      fetch_media_message_window: {
        Args: { p_before_seq?: number; p_channel_id: string; p_limit?: number }
        Returns: Json
      }
      fetch_media_messages_since: {
        Args: { p_channel_id: string; p_limit?: number; p_since_seq: number }
        Returns: Json
      }
      fetch_mentioned_users: {
        Args: { _username: string; _workspace_id: string }
        Returns: {
          avatar_updated_at: string
          avatar_url: string
          created_at: string
          display_name: string
          full_name: string
          id: string
          username: string
        }[]
      }
      fetch_message_window: {
        Args: {
          p_after_limit?: number
          p_anchor_kind: string
          p_anchor_value?: string
          p_before_limit?: number
          p_channel_id: string
        }
        Returns: Json
      }
      fetch_messages_since: {
        Args: { p_channel_id: string; p_limit?: number; p_since_seq: number }
        Returns: Json
      }
      get_active_users_summary: { Args: Record<PropertyKey, never>; Returns: Json }
      get_admin_notification_stats: { Args: Record<PropertyKey, never>; Returns: Json }
      get_admin_platform_stats: { Args: Record<PropertyKey, never>; Returns: Json }
      get_all_workspace_media_storage_stats: {
        Args: Record<PropertyKey, never>
        Returns: {
          name: string
          object_count: number
          quota_bytes: number
          slug: string
          total_bytes: number
          usage_percent: number
          workspace_id: string
        }[]
      }
      get_bookmark_stats: { Args: { p_workspace_id?: string }; Returns: Json }
      get_channel_aggregate_data: {
        Args: { anchor_message_id?: string; input_channel_id: string; message_limit?: number }
        Returns: {
          anchor_message_timestamp: string
          channel_info: Json
          channel_member_info: Json
          has_more_newer: boolean
          has_more_older: boolean
          is_user_channel_member: boolean
          last_messages: Json
          last_read_message_id: string
          last_read_message_timestamp: string
          last_read_seq: number
          newer_cursor: string
          older_cursor: string
          peer_max_read_seq: number
          pinned_messages: Json
          total_messages_since_last_read: number
          unread_message: boolean
        }[]
      }
      get_channel_members_by_last_read_update: {
        Args: { _channel_id: string; _timestamp: string }
        Returns: {
          avatar_updated_at: string
          avatar_url: string
          display_name: string
          full_name: string
          last_read_update_at: string
          user_id: string
          username: string
        }[]
      }
      get_channel_notif_state: {
        Args: { _channel_id: string }
        Returns: Database['public']['Enums']['channel_notification_state']
      }
      get_cron_job_health: {
        Args: Record<PropertyKey, never>
        Returns: {
          jobname: string
          last_run_status: string
          last_success_at: string
        }[]
      }
      get_document_chat_deletion_impact: { Args: { p_document_id: string }; Returns: Json }
      get_document_follow_state: { Args: { p_document_id: string }; Returns: boolean }
      get_document_member_previews: {
        Args: { p_document_ids: string[] }
        Returns: {
          document_id: string
          member_count: number
          previews: Json
        }[]
      }
      get_document_members: {
        Args: { p_document_id: string }
        Returns: {
          avatar_updated_at: string
          avatar_url: string
          display_name: string
          full_name: string
          is_caller: boolean
          joined_at: string
          last_visit_at: string
          member_id: string
          username: string
        }[]
      }
      get_document_view_stats: { Args: { p_document_slug: string }; Returns: Json }
      get_document_view_stats_batch: {
        Args: { p_slugs: string[] }
        Returns: {
          document_slug: string
          last_viewed_at: string
          unique_users_7d: number
          views_30d: number
          views_7d: number
        }[]
      }
      get_document_views_summary: { Args: Record<PropertyKey, never>; Returns: Json }
      get_document_views_trend: {
        Args: { p_days?: number; p_document_slug?: string }
        Returns: {
          unique_visitors: number
          view_date: string
          views: number
        }[]
      }
      get_email_bounces: {
        Args: { p_bounce_type?: string; p_days?: number; p_limit?: number }
        Returns: {
          bounce_id: string
          bounce_type: string
          bounced_at: string
          email: string
          provider: string
          reason: string
          user_id: string
          username: string
        }[]
      }
      get_email_failure_summary: {
        Args: Record<PropertyKey, never>
        Returns: {
          affected_users: number
          error_category: string
          failure_count: number
          last_failure_at: string
          source: string
        }[]
      }
      get_failed_push_subscriptions: {
        Args: { p_limit?: number; p_min_failures?: number }
        Returns: {
          created_at: string
          error_category: string
          failed_count: number
          is_active: boolean
          last_error: string
          last_failure_at: string
          platform: string
          subscription_id: string
          user_email: string
          user_id: string
          username: string
        }[]
      }
      get_ghost_accounts_summary: { Args: { p_min_age_days?: number }; Returns: Json }
      get_ghost_summary_public: {
        Args: Record<PropertyKey, never>
        Returns: {
          active_count: number
          never_active_count: number
          soft_deleted_count: number
          total_public_users: number
        }[]
      }
      get_notification_health: { Args: Record<PropertyKey, never>; Returns: Json }
      get_notification_preferences: { Args: Record<PropertyKey, never>; Returns: Json }
      get_pgmq_queue_metrics: {
        Args: Record<PropertyKey, never>
        Returns: {
          oldest_msg_age_sec: number
          queue_length: number
          queue_name: string
          total_messages: number
        }[]
      }
      get_push_failure_summary: {
        Args: Record<PropertyKey, never>
        Returns: {
          affected_users: number
          error_category: string
          failure_count: number
          last_failure_at: string
          platform: string
          sample_errors: string[]
        }[]
      }
      get_push_queue_stats: { Args: Record<PropertyKey, never>; Returns: Json }
      get_push_subscription_summary: { Args: Record<PropertyKey, never>; Returns: Json }
      get_signups_per_day: {
        Args: { p_days?: number }
        Returns: {
          day: string
          signups: number
        }[]
      }
      get_top_viewed_documents: {
        Args: { p_days?: number; p_limit?: number }
        Returns: {
          avg_duration_ms: number
          bounce_rate: number
          document_slug: string
          unique_visitors: number
          views: number
        }[]
      }
      get_unread_counts_by_workspace: {
        Args: { p_workspace_ids: string[] }
        Returns: {
          direct_unread_count: number
          passive_unread_count: number
          workspace_id: string
        }[]
      }
      get_unread_notif_count: { Args: { _workspace_id?: string }; Returns: number }
      get_unread_notif_counts: {
        Args: { p_workspace_id?: string }
        Returns: {
          direct_unread_count: number
          passive_unread_count: number
        }[]
      }
      get_unread_notifications_paginated: {
        Args: { _page?: number; _page_size?: number; _type?: string; _workspace_id?: string }
        Returns: Json[]
      }
      get_user_bookmarks: {
        Args: {
          p_archived?: boolean
          p_limit?: number
          p_marked_as_read?: boolean
          p_offset?: number
          p_workspace_id?: string
        }
        Returns: {
          bookmark_archived_at: string
          bookmark_created_at: string
          bookmark_id: number
          bookmark_marked_at: string
          bookmark_metadata: Json
          bookmark_updated_at: string
          channel_name: string
          channel_slug: string
          message_channel_id: string
          message_content: string
          message_created_at: string
          message_html: string
          message_id: string
          message_type: Database['public']['Enums']['message_type']
          message_user_id: string
          user_details: Json
          workspace_id: string
          workspace_name: string
          workspace_slug: string
        }[]
      }
      get_user_deletion_impact: {
        Args: { p_user_id: string }
        Returns: {
          channel_memberships: number
          email_queue_items: number
          has_blocking_messages: boolean
          message_count: number
          notifications_received: number
          push_subscriptions: number
        }[]
      }
      get_user_lifecycle_segments: { Args: Record<PropertyKey, never>; Returns: Json }
      get_workspace_media_storage_stats: { Args: { p_workspace_id: string }; Returns: Json }
      get_workspace_media_storage_summary: { Args: Record<PropertyKey, never>; Returns: Json }
      get_workspace_notifications: {
        Args: {
          p_is_read?: boolean
          p_limit?: number
          p_offset?: number
          p_user_id?: string
          p_workspace_id?: string
        }
        Returns: Json[]
      }
      hook_block_password_tokens: { Args: { event: Json }; Returns: Json }
      is_admin: { Args: { check_user_id: string }; Returns: boolean }
      join_workspace: { Args: { _workspace_id: string }; Returns: boolean }
      list_admin_users: {
        Args: {
          p_delivery?: string
          p_limit?: number
          p_offset?: number
          p_role?: string
          p_search?: string
          p_sort_by?: string
          p_sort_dir?: string
          p_status?: string
        }
        Returns: {
          android: boolean
          avatar_updated_at: string
          avatar_url: string
          created_at: string
          deleted_at: string
          email: string
          email_enabled: boolean
          full_name: string
          id: string
          ios: boolean
          is_admin: boolean
          online_at: string
          status: string
          total_count: number
          username: string
          web: boolean
        }[]
      }
      list_ghost_accounts: {
        Args: {
          p_ghost_type?: string
          p_include_anonymous?: boolean
          p_limit?: number
          p_min_age_days?: number
          p_offset?: number
        }
        Returns: {
          age_days: number
          created_at: string
          email: string
          email_confirmed_at: string
          full_name: string
          ghost_type: string
          has_public_profile: boolean
          is_anonymous: boolean
          last_sign_in_at: string
          provider: string
          total_count: number
          user_id: string
          username: string
        }[]
      }
      list_stale_anonymous_user_ids: {
        Args: { p_limit?: number; p_min_age_days?: number }
        Returns: {
          total_matching: number
          user_id: string
        }[]
      }
      list_workspace_media_storage: {
        Args: {
          p_limit?: number
          p_offset?: number
          p_search?: string
          p_sort_by?: string
          p_sort_dir?: string
        }
        Returns: {
          name: string
          object_count: number
          quota_bytes: number
          slug: string
          total_bytes: number
          total_count: number
          usage_percent: number
          workspace_id: string
        }[]
      }
      mark_bookmark_as_read: {
        Args: { p_bookmark_id: number; p_mark_as_read?: boolean }
        Returns: boolean
      }
      mark_document_connection_closed: {
        Args: { p_closed_at: string; p_document_id: string; p_user_id: string }
        Returns: boolean
      }
      mark_workspace_notifications_as_read: { Args: { p_workspace_id?: string }; Returns: number }
      message_content_preview: {
        Args: {
          p_content: string
          p_medias: Json
          p_type?: Database['public']['Enums']['message_type']
        }
        Returns: string
      }
      message_counter_batch_worker: { Args: Record<PropertyKey, never>; Returns: undefined }
      notifications_summary: { Args: { _workspace_id?: string }; Returns: Json }
      notify_document_content_change: {
        Args: {
          p_action_url?: string
          p_actor_id?: string
          p_document_id: string
          p_editor_ids?: string[]
          p_occupant_ids?: string[]
          p_only_user?: string
        }
        Returns: number
      }
      notify_document_title_change: {
        Args: {
          p_actor_id: string
          p_document_id: string
          p_title_from: string
          p_title_to: string
        }
        Returns: number
      }
      process_document_views_queue: { Args: Record<PropertyKey, never>; Returns: Json }
      process_email_queue: { Args: Record<PropertyKey, never>; Returns: Json }
      purge_document_footprint: {
        Args: { p_document_id: string; p_slug: string }
        Returns: undefined
      }
      record_email_bounce: {
        Args: { p_bounce_type: string; p_email: string; p_provider?: string; p_reason?: string }
        Returns: string
      }
      record_push_subscription_failure: {
        Args: { p_error: string; p_subscription_id: string }
        Returns: {
          deactivated: boolean
          failed_count: number
          is_active: boolean
        }[]
      }
      reenable_email_notifications: { Args: Record<PropertyKey, never>; Returns: Json }
      refuse_connected_app_request: { Args: Record<PropertyKey, never>; Returns: undefined }
      register_push_subscription: {
        Args: {
          p_device_id: string
          p_device_name: string
          p_platform: string
          p_push_credentials: Json
        }
        Returns: string
      }
      remove_reaction: { Args: { p_emoji: string; p_message_id: string }; Returns: Json }
      set_document_follow: { Args: { p_document_id: string; p_follow: boolean }; Returns: boolean }
      toggle_message_bookmark: { Args: { p_message_id: string }; Returns: Json }
      truncate_content: { Args: { input_content: string; max_length?: number }; Returns: string }
      unregister_push_subscription: { Args: { p_device_id: string }; Returns: boolean }
      update_email_status: {
        Args: { p_error_message?: string; p_queue_id: string; p_status: string }
        Returns: boolean
      }
      update_notification_preferences: { Args: { p_patch: Json }; Returns: Json }
      update_profile: {
        Args: { p_full_name?: string; p_profile_patch?: Json; p_username?: string }
        Returns: Json
      }
      update_view_duration: { Args: { p_duration_ms: number; p_view_id: string }; Returns: boolean }
      user_details_json: {
        Args: {
          u: Omit<
            Database['public']['Tables']['users']['Row'],
            Database['public']['Tables']['users']['ComputedFields']
          >
        }
        Returns: Json
      }
    }
    Enums: {
      app_permission:
        | 'channels.create'
        | 'channels.delete'
        | 'channels.edit'
        | 'messages.create'
        | 'messages.delete'
        | 'messages.edit'
        | 'users.view'
        | 'users.edit'
        | 'users.delete'
        | 'roles.create'
        | 'roles.edit'
        | 'roles.delete'
      app_role: 'admin' | 'moderator' | 'member' | 'guest'
      channel_member_role: 'MEMBER' | 'ADMIN' | 'MODERATOR' | 'GUEST'
      channel_notification_state: 'MENTIONS' | 'ALL' | 'MUTED'
      channel_type: 'PUBLIC' | 'BROADCAST' | 'ARCHIVE' | 'DIRECT' | 'GROUP'
      message_type:
        | 'text'
        | 'image'
        | 'video'
        | 'audio'
        | 'link'
        | 'giphy'
        | 'file'
        | 'notification'
        | 'comment'
      notification_category:
        | 'mention'
        | 'message'
        | 'reply'
        | 'reaction'
        | 'channel_event'
        | 'direct_message'
        | 'invitation'
        | 'system_alert'
        | 'content_change'
      notification_type:
        | 'message'
        | 'channel_invite'
        | 'mention'
        | 'reply'
        | 'channel_update'
        | 'member_join'
        | 'member_leave'
        | 'user_activity'
        | 'task_assignment'
        | 'event_reminder'
        | 'system_update'
        | 'security_alert'
        | 'like_reaction'
        | 'feedback_request'
        | 'performance_insight'
      user_status: 'ONLINE' | 'OFFLINE' | 'AWAY' | 'BUSY' | 'INVISIBLE' | 'TYPING'
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, 'public'>]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])
    : never) = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
    ? (DefaultSchema['Tables'] & DefaultSchema['Views'])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema['Tables'] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
    : never) = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
    ? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema['Tables'] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
    : never) = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
    ? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    keyof DefaultSchema['Enums'] | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums']
    : never) = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums'][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema['Enums']
    ? DefaultSchema['Enums'][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    keyof DefaultSchema['CompositeTypes'] | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes']
    : never) = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes'][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema['CompositeTypes']
    ? DefaultSchema['CompositeTypes'][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  graphql_public: {
    Enums: {}
  },
  public: {
    Enums: {
      app_permission: [
        'channels.create',
        'channels.delete',
        'channels.edit',
        'messages.create',
        'messages.delete',
        'messages.edit',
        'users.view',
        'users.edit',
        'users.delete',
        'roles.create',
        'roles.edit',
        'roles.delete'
      ],
      app_role: ['admin', 'moderator', 'member', 'guest'],
      channel_member_role: ['MEMBER', 'ADMIN', 'MODERATOR', 'GUEST'],
      channel_notification_state: ['MENTIONS', 'ALL', 'MUTED'],
      channel_type: ['PUBLIC', 'BROADCAST', 'ARCHIVE', 'DIRECT', 'GROUP'],
      message_type: [
        'text',
        'image',
        'video',
        'audio',
        'link',
        'giphy',
        'file',
        'notification',
        'comment'
      ],
      notification_category: [
        'mention',
        'message',
        'reply',
        'reaction',
        'channel_event',
        'direct_message',
        'invitation',
        'system_alert',
        'content_change'
      ],
      notification_type: [
        'message',
        'channel_invite',
        'mention',
        'reply',
        'channel_update',
        'member_join',
        'member_leave',
        'user_activity',
        'task_assignment',
        'event_reminder',
        'system_update',
        'security_alert',
        'like_reaction',
        'feedback_request',
        'performance_insight'
      ],
      user_status: ['ONLINE', 'OFFLINE', 'AWAY', 'BUSY', 'INVISIBLE', 'TYPING']
    }
  }
} as const
