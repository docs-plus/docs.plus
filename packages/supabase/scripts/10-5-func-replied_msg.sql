-- Reply-aware row hook: snapshot the parent preview before insert.
-- Reply metadata tracking and channel preview updates moved into
-- handle_message_insert_side_effects() in 10-func-notifications.sql (#858).

-- Stamps the parent's truncated content onto the reply row before insert
-- so the UI can render the quoted preview without an extra join.
CREATE OR REPLACE FUNCTION public.set_replied_message_preview()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    parent_channel_id public.messages.channel_id%TYPE;
    original_message_content TEXT;
    original_medias JSONB;
    original_type public.message_type;
    truncated_content TEXT;
BEGIN
    -- Only proceed if this message is a reply
    IF NEW.reply_to_message_id IS NOT NULL THEN
        -- A reply must stay in its parent's channel.
        SELECT channel_id
          INTO parent_channel_id
          FROM public.messages
         WHERE id = NEW.reply_to_message_id;

        IF FOUND AND parent_channel_id IS DISTINCT FROM NEW.channel_id THEN
            RAISE EXCEPTION 'Reply parent % is in another channel.', NEW.reply_to_message_id
                USING ERRCODE = '22023';
        END IF;

        -- Retrieve the content of the original message, only if not deleted
        SELECT content, medias, type
          INTO original_message_content, original_medias, original_type
          FROM public.messages
         WHERE id = NEW.reply_to_message_id AND deleted_at IS NULL;

        IF FOUND THEN
            truncated_content := message_content_preview(
                original_message_content,
                original_medias,
                original_type
            );
            NEW.replied_message_preview := truncated_content;
        ELSE
            -- Original message does not exist or has been deleted
            NEW.replied_message_preview := 'The original message is not available.';
        END IF;
    END IF;

    -- Proceed with the insert operation
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.set_replied_message_preview() IS 'Sets the preview content for replied messages by truncating the original message content.';

REVOKE ALL ON FUNCTION public.set_replied_message_preview() FROM PUBLIC, anon, authenticated;

-- Trigger: set_reply_message_preview
DROP TRIGGER IF EXISTS set_reply_message_preview ON public.messages;
CREATE TRIGGER set_reply_message_preview
BEFORE INSERT ON public.messages
FOR EACH ROW
WHEN (NEW.reply_to_message_id IS NOT NULL)
EXECUTE FUNCTION public.set_replied_message_preview();

COMMENT ON TRIGGER set_reply_message_preview ON public.messages IS 'Sets the replied_message_preview field when a new reply message is created.';
