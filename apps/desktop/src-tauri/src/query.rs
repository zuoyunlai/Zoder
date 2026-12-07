pub fn decode_query_value(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'+' => {
                decoded.push(b' ');
                index += 1;
            }
            b'%' if index + 2 < bytes.len() => {
                match (hex_value(bytes[index + 1]), hex_value(bytes[index + 2])) {
                    (Some(high), Some(low)) => {
                        decoded.push(high * 16 + low);
                        index += 3;
                    }
                    _ => {
                        decoded.push(bytes[index]);
                        index += 1;
                    }
                }
            }
            byte => {
                decoded.push(byte);
                index += 1;
            }
        }
    }
    String::from_utf8_lossy(&decoded).into_owned()
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::decode_query_value;

    #[test]
    fn leaves_plain_tokens_untouched() {
        assert_eq!(decode_query_value("abc-123_x"), "abc-123_x");
    }

    #[test]
    fn decodes_percent_escapes() {
        assert_eq!(decode_query_value("%41%42"), "AB");
    }

    #[test]
    fn decodes_plus_as_space() {
        assert_eq!(decode_query_value("a+b"), "a b");
    }

    #[test]
    fn keeps_invalid_escapes() {
        assert_eq!(decode_query_value("%ZZ"), "%ZZ");
        assert_eq!(decode_query_value("%4"), "%4");
    }

    #[test]
    fn decodes_utf8_bytes() {
        assert_eq!(decode_query_value("%E4%BD%A0"), "你");
    }
}
